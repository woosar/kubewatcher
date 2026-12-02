//! Everything the app knows between calls: where commands run, the machine, the journal,
//! the tools, the kubeconfig files and a running experiment. Lists and actions come from
//! `kubewatcher_core::ops`, so they match the terminal UI command for command.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use kubewatcher_core::data_structures::{Completer, Experiment, Journal, KubeTable, Machine, RunMode, Tool};
use kubewatcher_core::helpers;
use kubewatcher_core::ops::Kubeconfigs;
use kubewatcher_core::runner::{self, Runner, TargetEnv};
use serde::Serialize;

use crate::diag;

/// What the app shows about where it runs.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    /// "wsl", "linux" or "macos".
    pub mode: String,
    /// The WSL distribution in use (Windows only).
    pub distro: String,
    pub distros: Vec<String>,
    pub home: String,
    /// Why nothing can run (WSL missing, no home directory).
    pub problem: Option<String>,
}

#[derive(Default)]
pub struct Session {
    pub env: Mutex<Environment>,
    pub machine: Mutex<Option<Machine>>,
    pub journal: Mutex<Journal>,
    pub tools: Mutex<Vec<Tool>>,
    pub kubeconfigs: Mutex<Kubeconfigs>,
    pub completer: Mutex<Completer>,
    pub experiment: Mutex<Option<Experiment>>,
    pub config_dir: Mutex<Option<PathBuf>>,
}

/// Settings of the desktop app itself, in `<config dir>/desktop.json`.
#[derive(Clone, Debug, Default, serde::Deserialize, Serialize)]
pub struct DesktopSettings {
    /// The WSL distribution to use; empty means WSL's default.
    #[serde(default)]
    pub distro: String,
}

impl Session {
    /// Works out where commands run and reads the target's environment. On Windows that is
    /// a WSL distribution (`distro`, or WSL's default), elsewhere this machine.
    pub fn start(&self, distro: Option<String>) -> Environment {
        let env = if cfg!(windows) { self.start_wsl(distro) } else { self.start_native() };
        *self.env.lock().unwrap() = env.clone();
        env
    }

    fn start_native(&self) -> Environment {
        runner::set(Runner::Native);
        let mode = if cfg!(target_os = "macos") { "macos" } else { "linux" };
        match TargetEnv::from_process() {
            Some(target) => self.adopt(&Runner::Native, &target, mode, String::new(), Vec::new()),
            None => Environment { mode: mode.into(), problem: Some("no home directory ($HOME is not set)".into()), ..Default::default() },
        }
    }

    fn start_wsl(&self, distro: Option<String>) -> Environment {
        let distros = list_distros();
        let distro = distro.filter(|d| !d.is_empty());
        // The probe runs before the runner knows the distribution's name, so through a plain runner.
        let probe = Runner::Wsl { distro: distro.clone(), root: PathBuf::new() };
        let mut command = probe.command(&helpers::shell(runner::PROBE_SCRIPT), &[]);
        diag::write(&format!("run   [probe: what the WSL distribution reports] {}", helpers::describe_command(&command)));
        let output = command.output();
        match &output {
            Ok(out) => diag::write(&format!(
                "{}  [probe] {}{}",
                if out.status.success() { "ok  " } else { "FAIL" },
                out.status,
                helpers::describe_output(&[], &String::from_utf8_lossy(&out.stdout), &String::from_utf8_lossy(&out.stderr))
            )),
            Err(e) => diag::write(&format!("FAIL  [probe] wsl.exe could not be started: {e}")),
        }
        let target = match output {
            Ok(out) if out.status.success() => TargetEnv::parse(&String::from_utf8_lossy(&out.stdout)),
            Ok(out) => {
                let problem = String::from_utf8_lossy(&out.stderr).replace('\0', "").trim().to_string();
                return Environment { mode: "wsl".into(), distros, problem: Some(format!("WSL did not start: {problem}")), ..Default::default() };
            }
            Err(e) => {
                return Environment {
                    mode: "wsl".into(),
                    distros,
                    problem: Some(format!("wsl.exe could not be started ({e}). kubewatcher runs kubectl, helm and flux inside WSL: install it with `wsl --install`.")),
                    ..Default::default()
                };
            }
        };
        let Some(target) = target else {
            return Environment { mode: "wsl".into(), distros, problem: Some("the WSL distribution reported no home directory".into()), ..Default::default() };
        };
        let name = if target.distro.is_empty() { distro.clone().unwrap_or_default() } else { target.distro.clone() };
        let runner = runner::wsl(distro, &name);
        diag::write(&format!(
            "info  probe says: HOME={:?} SHELL={:?} XDG_CONFIG_HOME={:?} XDG_STATE_HOME={:?} WSL_DISTRO_NAME={:?}\n  PATH={}\n  runner: {runner:?}",
            target.home, target.shell, target.xdg_config_home, target.xdg_state_home, target.distro, target.path
        ));
        if name.is_empty() {
            diag::write("WARN  the distribution's name is unknown (no WSL_DISTRO_NAME, none chosen): its files can't be reached from Windows");
        }
        runner::set(runner.clone());
        self.adopt(&runner, &target, "wsl", name, distros)
    }

    /// Takes over the target's environment: PATH, KUBECONFIG, the journal and the tools.
    fn adopt(&self, runner: &Runner, target: &TargetEnv, mode: &str, distro: String, distros: Vec<String>) -> Environment {
        let machine = Machine::from_target(target, runner);
        log_path("home directory (seen from Windows)", &machine.home);
        log_path("kubeconfig", &machine.home.join(".kube").join("config"));
        helpers::set_child_env("PATH", machine.search_path.clone());
        *self.journal.lock().unwrap() = Journal::open(Some(target.journal_dir(runner)));
        *self.config_dir.lock().unwrap() = Some(target.config_dir(runner));
        *self.tools.lock().unwrap() = Tool::all(&machine);
        let home = runner.target_path(&machine.home);
        diag::write(&format!("info  config dir: {}\n  journal dir: {}", target.config_dir(runner).display(), target.journal_dir(runner).display()));
        *self.machine.lock().unwrap() = Some(machine);
        self.rebuild_kubeconfig();
        log_login_shell_kubeconfig(target.shell.clone());
        Environment { mode: mode.into(), distro, distros, home, problem: None }
    }

    /// Points KUBECONFIG at ~/.kube/config plus every file in config.d, like the shell's
    /// `kubeconfig_rebuild`; returns the files kubectl reads.
    pub fn rebuild_kubeconfig(&self) -> Vec<PathBuf> {
        let machine = self.machine.lock().unwrap();
        let Some(machine) = machine.as_ref() else {
            diag::write("WARN  kubeconfig: not connected yet, no files");
            return Vec::new();
        };
        let config_d = machine.home.join(".kube").join("config.d");
        let files = match helpers::rebuild_kubeconfig(&machine.home, None) {
            Some(value) => {
                let files = runner::split_target_list(&value);
                diag::write(&format!("info  kubeconfig: {} exists, so KUBECONFIG={}", config_d.display(), value.to_string_lossy()));
                helpers::set_child_env("KUBECONFIG", value);
                files
            }
            None => {
                let why = std::fs::read_dir(&config_d).err().map_or_else(|| "readable, yet nothing rebuilt".to_string(), |e| e.to_string());
                let files = helpers::kubeconfig_files(&machine.home);
                diag::write(&format!(
                    "info  kubeconfig: no {} ({why}); KUBECONFIG stays {:?} (a KUBECONFIG of the Windows process only picks the files read here, it is not passed into WSL)",
                    config_d.display(),
                    helpers::child_env("KUBECONFIG").map(|v| v.to_string_lossy().into_owned())
                ));
                files
            }
        };
        for file in &files {
            log_path("kubeconfig file", file);
        }
        files
    }

    pub fn machine(&self) -> Option<Machine> {
        self.machine.lock().unwrap().clone()
    }

    /// Runs a read to completion, journaled.
    pub fn read(&self, argv: &[String], origin: &str, auto: bool) -> Result<String, String> {
        let id = self.journal.lock().unwrap().record(argv, origin, RunMode::Capture, auto);
        let result = helpers::run_capture(argv);
        self.finish(id, &result);
        result
    }

    pub fn finish(&self, id: u64, result: &Result<String, String>) {
        let mut journal = self.journal.lock().unwrap();
        match result {
            Ok(text) => journal.finish(id, true, text.lines().find(|l| !l.trim().is_empty()).unwrap_or("ok")),
            Err(e) => journal.finish(id, false, e),
        }
    }

    /// Records a step the app does itself as its equivalent command.
    pub fn step(&self, argv: Vec<String>, origin: &str, outcome: Result<String, String>) -> Result<String, String> {
        let id = self.journal.lock().unwrap().record(&argv, origin, RunMode::Capture, false);
        self.finish(id, &outcome);
        outcome
    }
}

/// The installed WSL distributions; empty off Windows or without WSL.
pub fn list_distros() -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    let mut command = std::process::Command::new("wsl.exe");
    command.args(["-l", "-q"]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    diag::write(&format!("run   [installed WSL distributions] {}", helpers::describe_command(&command)));
    match command.output() {
        Ok(out) => {
            let distros = runner::parse_wsl_list(&out.stdout);
            diag::write(&format!("{}  [installed WSL distributions] {} -> {distros:?}", if out.status.success() { "ok  " } else { "FAIL" }, out.status));
            distros
        }
        Err(e) => {
            diag::write(&format!("FAIL  [installed WSL distributions] wsl.exe could not be started: {e}"));
            Vec::new()
        }
    }
}

/// Logs whether a host path exists and what it is, or why it can't be read.
fn log_path(what: &str, path: &Path) {
    let (level, state) = match std::fs::metadata(path) {
        Ok(m) if m.is_dir() => ("info", "directory".to_string()),
        Ok(m) => ("info", format!("file, {} bytes", m.len())),
        Err(e) => ("WARN", format!("not readable: {e}")),
    };
    diag::write(&format!("{level}  {what}: {} ({state})", path.display()));
}

/// Logs the KUBECONFIG the user's interactive login shell sets (~/.bashrc, ~/.zshrc, ...)
/// next to the one the app uses. The app reads its environment without those files, so a
/// KUBECONFIG set there, which the terminal UI inherits when started from that shell, is not
/// seen here. On a thread with a time limit, since an rc file may wait for input.
fn log_login_shell_kubeconfig(shell: String) {
    let shell = if shell.is_empty() { "sh".to_string() } else { shell };
    let argv = vec![shell, "-lic".to_string(), r#"printf '\n@@KW@@%s@@KW@@\n' "$KUBECONFIG""#.to_string()];
    let command = runner::current().command(&argv, &[]);
    std::thread::spawn(move || {
        let Some(out) = diag::probe(command, "KUBECONFIG of your interactive login shell (diagnostic only)", std::time::Duration::from_secs(15)) else { return };
        let value = out.split("@@KW@@").nth(1).unwrap_or_default().to_string();
        let current = helpers::child_env("KUBECONFIG").map(|v| v.to_string_lossy().into_owned()).unwrap_or_default();
        if value.is_empty() {
            diag::write("info  your login shell sets no KUBECONFIG (kubectl uses ~/.kube/config there)");
            return;
        }
        let missing: Vec<&str> = value.split(':').filter(|f| !f.is_empty() && !current.split(':').any(|c| c == *f)).collect();
        let note = if missing.is_empty() {
            String::new()
        } else {
            format!("\n  in your shell but not in the app (their contexts are missing here): {}", missing.join(", "))
        };
        diag::write(&format!(
            "{}  your login shell sets KUBECONFIG={value}\n  the app uses KUBECONFIG={current}{note}",
            if missing.is_empty() { "info" } else { "WARN" }
        ));
    });
}

/// A table as the frontend draws it.
#[derive(Clone, Debug, Default, Serialize)]
pub struct Table {
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

impl From<KubeTable> for Table {
    fn from(table: KubeTable) -> Self {
        Self { headers: table.headers, rows: table.rows }
    }
}
