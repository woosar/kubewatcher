//! Processes that keep running: streams (`logs -f`, reconcile progress), port-forwards and
//! terminals (`exec -it`, `edit`, typed `!cmd`, the k3s import over ssh). Their output
//! reaches the frontend as events.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;

use kubewatcher_core::helpers;
use kubewatcher_core::runner;
use portable_pty::{CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub fn next_id() -> u64 {
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone, Serialize)]
pub struct Line {
    pub id: u64,
    pub line: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    pub id: u64,
    pub ok: bool,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct PtyData {
    pub id: u64,
    pub data: String,
}

/// A port-forward running in the background.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Forward {
    pub id: u64,
    pub label: String,
    pub journal: u64,
}

pub struct Terminal {
    pub master: Box<dyn MasterPty + Send>,
    pub writer: Box<dyn Write + Send>,
    pub killer: Box<dyn portable_pty::ChildKiller + Send + Sync>,
}

/// A running stream: the window that started it, and the process.
type Stream = (String, Arc<Mutex<Child>>);

#[derive(Default)]
pub struct Procs {
    /// Running streams with the window that started them (closing it stops them).
    pub streams: Mutex<HashMap<u64, Stream>>,
    pub forwards: Mutex<Vec<(Forward, Child)>>,
    pub terminals: Mutex<HashMap<u64, Terminal>>,
}

/// What happens when a stream ends: its outcome goes to the journal.
pub type OnEnd = Box<dyn FnOnce(Result<(), String>) + Send>;

impl Procs {
    /// Starts `argv`; every output line is emitted as `stream-line`, the end as `stream-end`.
    pub fn stream(&self, app: &AppHandle, owner: &str, argv: &[String], on_end: OnEnd) -> Result<u64, String> {
        let id = next_id();
        let mut command = helpers::command(argv);
        crate::diag::write(&format!("start [stream {id}] {}", helpers::describe_command(&command)));
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                crate::diag::write(&format!("FAIL  [stream {id}] could not start: {e}"));
                format!("failed to run `{}`: {e}", argv[0])
            })?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let child = Arc::new(Mutex::new(child));
        self.streams.lock().unwrap().insert(id, (owner.to_string(), child.clone()));
        if let Some(err) = stderr {
            forward(app.clone(), id, err);
        }
        let app = app.clone();
        let argv = argv.to_vec();
        thread::spawn(move || {
            if let Some(out) = stdout {
                forward(app.clone(), id, out).join().ok();
            }
            // Polled, so `stop_stream` can take the lock and kill it meanwhile.
            let status = loop {
                match child.lock().unwrap().try_wait() {
                    Ok(Some(status)) => break Ok(status),
                    Ok(None) => {}
                    Err(e) => break Err(e),
                }
                thread::sleep(std::time::Duration::from_millis(50));
            };
            // `flux diff` exits 1 to say "there are differences", which is an answer.
            let differences = argv.starts_with(&["flux".to_string(), "diff".to_string()]) && status.as_ref().is_ok_and(|s| s.code() == Some(1));
            let outcome = if differences { Ok(()) } else { helpers::exit_outcome(&argv, status) };
            let message = match &outcome {
                Ok(()) => "stream ended".to_string(),
                Err(e) => format!("failed: {e}"),
            };
            crate::diag::write(&format!("end   [stream {id}] {}: {message}", helpers::shell_join(&argv)));
            let _ = app.emit("stream-end", Ended { id, ok: outcome.is_ok(), message });
            on_end(outcome);
        });
        Ok(id)
    }

    pub fn stop_stream(&self, id: u64) {
        if let Some((_, child)) = self.streams.lock().unwrap().remove(&id) {
            let _ = child.lock().unwrap().kill();
        }
    }

    /// Stops the streams a window started, when that window closes.
    pub fn stop_streams_of(&self, owner: &str) {
        self.streams.lock().unwrap().retain(|_, (who, child)| {
            if who != owner {
                return true;
            }
            let _ = child.lock().unwrap().kill();
            false
        });
    }

    pub fn forward(&self, argv: &[String], label: String, journal: u64) -> Result<Forward, String> {
        let mut command = helpers::command(argv);
        let id = next_id();
        crate::diag::write(&format!("start [forward {id}] {}", helpers::describe_command(&command)));
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                crate::diag::write(&format!("FAIL  [forward {id}] could not start: {e}"));
                format!("port-forward failed: {e}")
            })?;
        let forward = Forward { id, label, journal };
        self.forwards.lock().unwrap().push((forward.clone(), child));
        Ok(forward)
    }

    /// The port-forwards still running; ones that died are dropped with their error.
    pub fn reap_forwards(&self) -> (Vec<Forward>, Vec<(Forward, String)>) {
        let mut forwards = self.forwards.lock().unwrap();
        let mut dead = Vec::new();
        forwards.retain_mut(|(forward, child)| match child.try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
                let mut message = String::new();
                if let Some(mut err) = child.stderr.take() {
                    let _ = err.read_to_string(&mut message);
                }
                let message = message.trim().to_string();
                let message = if message.is_empty() { format!("exited with {status}") } else { message };
                crate::diag::write(&format!("end   [forward {}] {status}: {message}", forward.id));
                dead.push((forward.clone(), message));
                false
            }
            Err(e) => {
                dead.push((forward.clone(), e.to_string()));
                false
            }
        });
        (forwards.iter().map(|(f, _)| f.clone()).collect(), dead)
    }

    pub fn stop_forward(&self, id: u64) -> Option<Forward> {
        let mut forwards = self.forwards.lock().unwrap();
        let index = forwards.iter().position(|(f, _)| f.id == id)?;
        let (forward, mut child) = forwards.remove(index);
        let _ = child.kill();
        let _ = child.wait();
        Some(forward)
    }

    /// Runs `argv` on a pseudo terminal; output is emitted as `pty-data`, the end as
    /// `pty-exit` (with what was printed, for callers that need it). Output from `hide_from`
    /// on is captured but never shown (the k3s.yaml read over ssh).
    pub fn terminal(
        &self,
        app: &AppHandle,
        argv: &[String],
        cols: u16,
        rows: u16,
        hide_from: Option<String>,
        on_exit: Box<dyn FnOnce(Result<String, String>) + Send>,
    ) -> Result<u64, String> {
        let id = next_id();
        let pty = native_pty_system().openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
        let (program, args, env) = runner::current().wrap(argv, &helpers::child_env_snapshot());
        {
            // Logged as a std Command, which prints the same program, arguments and environment.
            let mut shown = std::process::Command::new(&program);
            shown.args(&args).envs(env.iter().map(|(n, v)| (n, v)));
            crate::diag::write(&format!("start [terminal {id}] {} (output is not logged)", helpers::describe_command(&shown)));
        }
        let mut command = CommandBuilder::new(program);
        command.args(args);
        for (name, value) in env {
            command.env(name, value);
        }
        command.env("TERM", "xterm-256color");
        let mut child = pty.slave.spawn_command(command).map_err(|e| {
            crate::diag::write(&format!("FAIL  [terminal {id}] could not start: {e}"));
            format!("failed to run `{}`: {e}", argv[0])
        })?;
        drop(pty.slave);
        let mut reader = pty.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pty.master.take_writer().map_err(|e| e.to_string())?;
        let killer = child.clone_killer();
        self.terminals.lock().unwrap().insert(id, Terminal { master: pty.master, writer, killer });
        let app = app.clone();
        let argv = argv.to_vec();
        thread::spawn(move || {
            let mut captured: Vec<u8> = Vec::new();
            let mut shown = 0usize;
            let mut buf = [0u8; 8192];
            // ConPTY (Windows) starts by asking for the cursor position and prints nothing
            // until it is answered. Answered here and kept from the view: the view may not know
            // this terminal yet, and a second answer from it would reach ssh as typed input.
            let mut cursor_asked = !cfg!(windows);
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let mut chunk = &buf[..n];
                let without_query;
                if !cursor_asked && let Some(at) = chunk.windows(4).position(|w| w == b"\x1b[6n") {
                    cursor_asked = true;
                    let answered = app.state::<Procs>().write(id, "\x1b[1;1R");
                    crate::diag::write(&format!("info  [terminal {id}] answered ConPTY's cursor position query: {answered:?}"));
                    without_query = [&chunk[..at], &chunk[at + 4..]].concat();
                    chunk = &without_query;
                }
                captured.extend_from_slice(chunk);
                let text = String::from_utf8_lossy(&captured);
                let visible = hide_from.as_deref().and_then(|h| text.find(h)).unwrap_or(text.len());
                if visible > shown {
                    let _ = app.emit("pty-data", PtyData { id, data: text[shown..visible].to_string() });
                    shown = visible;
                }
            }
            let status = child.wait();
            let outcome = match status {
                Ok(status) if status.success() => Ok(String::from_utf8_lossy(&captured).into_owned()),
                Ok(status) => Err(format!("exited with code {}", status.exit_code())),
                Err(e) => Err(format!("failed to run `{}`: {e}", argv[0])),
            };
            crate::diag::write(&format!("end   [terminal {id}] {}: {}", helpers::shell_join(&argv), outcome.as_ref().err().map_or("ok", |e| e.as_str())));
            if hide_from.as_deref().is_some_and(|h| String::from_utf8_lossy(&captured).contains(h)) {
                let _ = app.emit("pty-data", PtyData { id, data: format!("\r\n[read {} bytes, contents not shown]\r\n", captured.len()) });
            }
            let _ = app.emit("pty-exit", Ended { id, ok: outcome.is_ok(), message: outcome.as_ref().err().cloned().unwrap_or_default() });
            on_exit(outcome);
        });
        Ok(id)
    }

    pub fn write(&self, id: u64, data: &str) -> Result<(), String> {
        let mut terminals = self.terminals.lock().unwrap();
        let terminal = terminals.get_mut(&id).ok_or("that terminal has closed")?;
        terminal.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
    }

    pub fn resize(&self, id: u64, cols: u16, rows: u16) {
        if let Some(terminal) = self.terminals.lock().unwrap().get(&id) {
            let _ = terminal.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
        }
    }

    pub fn close(&self, id: u64) {
        if let Some(mut terminal) = self.terminals.lock().unwrap().remove(&id) {
            let _ = terminal.killer.kill();
        }
    }

    pub fn stop_all(&self) {
        for (_, (_, child)) in self.streams.lock().unwrap().drain() {
            let _ = child.lock().unwrap().kill();
        }
        for (_, mut child) in self.forwards.lock().unwrap().drain(..) {
            let _ = child.kill();
        }
        for (_, mut terminal) in self.terminals.lock().unwrap().drain() {
            let _ = terminal.killer.kill();
        }
    }
}

fn forward(app: AppHandle, id: u64, reader: impl Read + Send + 'static) -> thread::JoinHandle<()> {
    thread::spawn(move || {
        let mut reader = BufReader::new(reader);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = helpers::sanitize_line(String::from_utf8_lossy(&buf).trim_end_matches(['\n', '\r']));
                    if app.emit("stream-line", Line { id, line }).is_err() {
                        return;
                    }
                }
            }
        }
    })
}
