//! The diagnostic log: every process the app starts, exactly as the OS gets it (on Windows the
//! whole `wsl.exe … --exec env PATH=… KUBECONFIG=… kubectl …` line), how it ended with its
//! output, and the file system checks around it (which kubeconfig files were found where).
//! It lives on the host side (`%LOCALAPPDATA%\dev.woosar.kubewatcher\logs` on Windows), so it
//! is written even when WSL does not start; the previous run's log is kept next to it.

use std::collections::VecDeque;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use kubewatcher_core::helpers;

/// How many entries the in-app view keeps; the file keeps everything.
const KEPT_ENTRIES: usize = 3000;

struct Log {
    file: Option<File>,
    path: Option<PathBuf>,
    entries: VecDeque<String>,
}

static LOG: Mutex<Log> = Mutex::new(Log { file: None, path: None, entries: VecDeque::new() });

/// Starts the log file in `dir` (the previous one becomes `kubewatcher-desktop.previous.log`)
/// and routes every process kubewatcher-core starts into it.
pub fn open(dir: &Path) {
    let path = dir.join("kubewatcher-desktop.log");
    let file = fs::create_dir_all(dir).and_then(|()| {
        if path.exists() {
            let _ = fs::rename(&path, dir.join("kubewatcher-desktop.previous.log"));
        }
        File::create(&path)
    });
    {
        let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
        match file {
            Ok(file) => {
                log.file = Some(file);
                log.path = Some(path);
            }
            Err(e) => log.entries.push_back(format!("can't create the log file {}: {e} (logging in the app only)", path.display())),
        }
    }
    helpers::set_process_log(write);
}

/// Adds one entry (may span several lines), stamped with the time.
pub fn write(entry: &str) {
    let stamped = format!("{} {entry}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S%.3f"));
    let mut log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(file) = log.file.as_mut() {
        let _ = writeln!(file, "{stamped}");
        let _ = file.flush();
    }
    log.entries.push_back(stamped);
    while log.entries.len() > KEPT_ENTRIES {
        log.entries.pop_front();
    }
}

/// The kept entries, oldest first, and the log file.
pub fn snapshot() -> (Vec<String>, Option<PathBuf>) {
    let log = LOG.lock().unwrap_or_else(|e| e.into_inner());
    (log.entries.iter().cloned().collect(), log.path.clone())
}

/// Runs a diagnostic command that may hang (an interactive login shell) for at most
/// `limit`, logging what it ran and what came back; returns stdout on success.
pub fn probe(mut command: Command, label: &str, limit: Duration) -> Option<String> {
    write(&format!("run   [{label}] {}", helpers::describe_command(&command)));
    let started = Instant::now();
    let mut child = match command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
        Ok(child) => child,
        Err(e) => {
            write(&format!("FAIL  [{label}] could not start: {e}"));
            return None;
        }
    };
    // Read both pipes on threads so a chatty process can't block on a full pipe.
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).replace('\0', "")
        })
    };
    let stdout = read(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let stderr = read(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if started.elapsed() > limit => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break None,
        }
    };
    let (out, err) = (stdout.join().unwrap_or_default(), stderr.join().unwrap_or_default());
    let output = helpers::describe_output(&[], &out, &err);
    match status {
        Some(status) => write(&format!("{}  [{label}] {status} after {} ms{output}", if status.success() { "ok  " } else { "FAIL" }, started.elapsed().as_millis())),
        None => write(&format!("FAIL  [{label}] gave no answer within {} s, stopped{output}", limit.as_secs())),
    }
    status.filter(|s| s.success()).map(|_| out)
}
