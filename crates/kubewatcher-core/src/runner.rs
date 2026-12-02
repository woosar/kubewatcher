//! Where commands run. kubewatcher always drives Linux or macOS tools; on Linux and macOS
//! they run right here, on Windows they run inside a WSL distribution.
//!
//! Paths inside kubewatcher are *host* paths: what `std::fs` can open on this machine. For
//! WSL that is the distribution's file system seen from Windows
//! (`\\wsl.localhost\Ubuntu\home\me\.kube\config`). Whenever a path goes into a command line
//! or an environment variable it is translated to the *target* path the tools see
//! (`/home/me/.kube/config`) with [`target_path`]. Path lists in the environment (PATH,
//! KUBECONFIG) always use the target's `:` separator.

use std::ffi::{OsStr, OsString};
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::RwLock;

/// How commands are started.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub enum Runner {
    /// On this machine, as they are.
    #[default]
    Native,
    /// Through `wsl.exe` in a WSL distribution.
    Wsl {
        /// The distribution to use; None means WSL's default one.
        distro: Option<String>,
        /// Its file system as seen from Windows, e.g. `\\wsl.localhost\Ubuntu`.
        root: PathBuf,
    },
}

static RUNNER: RwLock<Runner> = RwLock::new(Runner::Native);

/// Sets how every command from now on is started.
pub fn set(runner: Runner) {
    *RUNNER.write().unwrap_or_else(|e| e.into_inner()) = runner;
}

/// How commands are started right now.
pub fn current() -> Runner {
    RUNNER.read().unwrap_or_else(|e| e.into_inner()).clone()
}

impl Runner {
    /// A host path as the tools see it.
    pub fn target_path(&self, path: &Path) -> String {
        match self {
            Runner::Native => path.display().to_string(),
            Runner::Wsl { root, .. } => match path.strip_prefix(root) {
                Ok(rest) => {
                    let parts: Vec<String> = rest
                        .components()
                        .filter_map(|c| match c {
                            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
                            _ => None,
                        })
                        .collect();
                    format!("/{}", parts.join("/"))
                }
                // Already a target path (or something outside the distribution).
                Err(_) => path.to_string_lossy().replace('\\', "/"),
            },
        }
    }

    /// A path the tools print or report, as a host path `std::fs` can open.
    pub fn host_path(&self, target: &str) -> PathBuf {
        match self {
            Runner::Native => PathBuf::from(target),
            Runner::Wsl { root, .. } => target.split('/').filter(|p| !p.is_empty()).fold(root.clone(), |dir, part| dir.join(part)),
        }
    }

    /// The program and arguments that start `argv` with `env` on the target.
    pub fn wrap(&self, argv: &[String], env: &[(&str, OsString)]) -> (OsString, Vec<OsString>, Vec<(String, OsString)>) {
        match self {
            Runner::Native => (
                OsString::from(&argv[0]),
                argv[1..].iter().map(OsString::from).collect(),
                env.iter().map(|(n, v)| (n.to_string(), v.clone())).collect(),
            ),
            Runner::Wsl { distro, .. } => {
                let mut args: Vec<OsString> = Vec::new();
                if let Some(distro) = distro {
                    args.push("-d".into());
                    args.push(distro.into());
                }
                // `env` sets the variables inside the distribution; WSL would not pass them on.
                args.push("--exec".into());
                args.push("env".into());
                for (name, value) in env {
                    let mut pair = OsString::from(format!("{name}="));
                    pair.push(value);
                    args.push(pair);
                }
                args.extend(argv.iter().map(OsString::from));
                (OsString::from("wsl.exe"), args, Vec::new())
            }
        }
    }

    /// A ready-to-spawn command for `argv` with `env` on the target.
    pub fn command(&self, argv: &[String], env: &[(&str, OsString)]) -> Command {
        let (program, args, env) = self.wrap(argv, env);
        let mut command = Command::new(program);
        command.args(args);
        for (name, value) in env {
            command.env(name, value);
        }
        #[cfg(windows)]
        {
            // No console window flashing up for every kubectl call.
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        command
    }

    /// The OS the tools run on.
    pub fn target_os(&self) -> TargetOs {
        match self {
            Runner::Wsl { .. } => TargetOs::Linux,
            Runner::Native if cfg!(target_os = "macos") => TargetOs::MacOs,
            Runner::Native => TargetOs::Linux,
        }
    }
}

/// The two systems kubewatcher installs tools for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TargetOs {
    Linux,
    MacOs,
}

impl TargetOs {
    /// How release assets spell the OS.
    pub fn asset_name(self) -> &'static str {
        match self {
            TargetOs::Linux => "linux",
            TargetOs::MacOs => "darwin",
        }
    }

    /// The command that checks `hash  file` lines from stdin.
    pub fn sha256_check(self) -> &'static str {
        match self {
            TargetOs::Linux => "sha256sum -c -",
            TargetOs::MacOs => "shasum -a 256 -c -",
        }
    }
}

/// [`Runner::target_path`] with the current runner.
pub fn target_path(path: &Path) -> String {
    current().target_path(path)
}

/// [`Runner::host_path`] with the current runner.
pub fn host_path(target: &str) -> PathBuf {
    current().host_path(target)
}

/// Host paths as one target path list (`a:b:c`).
pub fn join_target_list(paths: &[PathBuf]) -> OsString {
    let runner = current();
    OsString::from(paths.iter().map(|p| runner.target_path(p)).collect::<Vec<_>>().join(":"))
}

/// A target path list (`a:b:c`) as host paths.
pub fn split_target_list(list: &OsStr) -> Vec<PathBuf> {
    let runner = current();
    list.to_string_lossy().split(':').filter(|p| !p.is_empty()).map(|p| runner.host_path(p)).collect()
}

/// What the target's environment says, read once at start: home, PATH, login shell and
/// the XDG directories. On WSL also the distribution's name.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct TargetEnv {
    pub home: String,
    pub path: String,
    pub shell: String,
    pub xdg_config_home: String,
    pub xdg_state_home: String,
    pub distro: String,
}

/// The shell line that prints [`TargetEnv`], one value per line.
pub const PROBE_SCRIPT: &str = r#"printf '%s\n' "$HOME" "$PATH" "$SHELL" "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$WSL_DISTRO_NAME""#;

impl TargetEnv {
    /// Reads the output of [`PROBE_SCRIPT`].
    pub fn parse(output: &str) -> Option<Self> {
        let mut lines = output.lines().map(|l| l.trim_end_matches('\r').to_string());
        let home = lines.next().filter(|h| !h.is_empty())?;
        Some(Self {
            home,
            path: lines.next().unwrap_or_default(),
            shell: lines.next().unwrap_or_default(),
            xdg_config_home: lines.next().unwrap_or_default(),
            xdg_state_home: lines.next().unwrap_or_default(),
            distro: lines.next().unwrap_or_default(),
        })
    }

    /// This process's own environment (Linux, macOS).
    pub fn from_process() -> Option<Self> {
        let var = |name: &str| std::env::var(name).unwrap_or_default();
        let home = var("HOME");
        (!home.is_empty()).then(|| Self {
            home,
            path: var("PATH"),
            shell: var("SHELL"),
            xdg_config_home: var("XDG_CONFIG_HOME"),
            xdg_state_home: var("XDG_STATE_HOME"),
            distro: String::new(),
        })
    }

    /// `$XDG_CONFIG_HOME/kubewatcher` (or `~/.config/kubewatcher`) as a host path.
    pub fn config_dir(&self, runner: &Runner) -> PathBuf {
        let base = if self.xdg_config_home.is_empty() { format!("{}/.config", self.home) } else { self.xdg_config_home.clone() };
        runner.host_path(&base).join("kubewatcher")
    }

    /// `$XDG_STATE_HOME/kubewatcher/journal` (or `~/.local/state/...`) as a host path.
    pub fn journal_dir(&self, runner: &Runner) -> PathBuf {
        let base = if self.xdg_state_home.is_empty() { format!("{}/.local/state", self.home) } else { self.xdg_state_home.clone() };
        runner.host_path(&base).join("kubewatcher").join("journal")
    }
}

/// The WSL runner for `distro` (None: the default one) once its name is known.
pub fn wsl(distro: Option<String>, name: &str) -> Runner {
    Runner::Wsl { distro, root: PathBuf::from(format!(r"\\wsl.localhost\{name}")) }
}

/// Lists the installed WSL distributions from `wsl.exe -l -q`, which prints UTF-16.
pub fn parse_wsl_list(output: &[u8]) -> Vec<String> {
    let text = if output.len() >= 2 && output.iter().skip(1).step_by(2).take(8).all(|b| *b == 0) {
        let units: Vec<u16> = output.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(output).into_owned()
    };
    text.lines()
        .map(|l| l.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}' || c == '\0').to_string())
        .filter(|l| !l.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wsl_runner() -> Runner {
        Runner::Wsl { distro: Some("Ubuntu".into()), root: PathBuf::from(r"\\wsl.localhost\Ubuntu") }
    }

    #[test]
    fn native_runs_argv_as_it_is() {
        let argv = vec!["kubectl".to_string(), "get".into(), "pods".into()];
        let (program, args, env) = Runner::Native.wrap(&argv, &[("KUBECONFIG", "/h/.kube/config".into())]);
        assert_eq!(program, "kubectl");
        assert_eq!(args, ["get", "pods"]);
        assert_eq!(env, [("KUBECONFIG".to_string(), OsString::from("/h/.kube/config"))]);
        assert_eq!(Runner::Native.target_path(Path::new("/h/.kube")), "/h/.kube");
    }

    #[test]
    fn wsl_wraps_argv_and_sets_the_environment_inside() {
        let argv = vec!["kubectl".to_string(), "get".into(), "pods".into()];
        let (program, args, env) = wsl_runner().wrap(&argv, &[("PATH", "/h/.local/bin:/usr/bin".into())]);
        assert_eq!(program, "wsl.exe");
        assert_eq!(args, ["-d", "Ubuntu", "--exec", "env", "PATH=/h/.local/bin:/usr/bin", "kubectl", "get", "pods"]);
        assert!(env.is_empty());
        let default = Runner::Wsl { distro: None, root: PathBuf::from(r"\\wsl.localhost\Debian") };
        assert_eq!(default.wrap(&argv, &[]).1[..2], ["--exec", "env"]);
    }

    #[test]
    fn wsl_paths_translate_both_ways() {
        let runner = wsl_runner();
        let host = runner.host_path("/home/me/.kube/config.d");
        assert!(host.starts_with(r"\\wsl.localhost\Ubuntu"));
        assert_eq!(runner.target_path(&host), "/home/me/.kube/config.d");
        assert_eq!(runner.target_path(Path::new("/tmp/x")), "/tmp/x");
        assert_eq!(runner.target_os(), TargetOs::Linux);
    }

    #[test]
    fn probe_output_is_read_line_by_line() {
        let env = TargetEnv::parse("/home/me\r\n/usr/bin:/bin\n/usr/bin/zsh\n\n/x/state\nUbuntu-24.04\n").unwrap();
        assert_eq!(env.home, "/home/me");
        assert_eq!(env.path, "/usr/bin:/bin");
        assert_eq!(env.distro, "Ubuntu-24.04");
        assert_eq!(env.config_dir(&Runner::Native), PathBuf::from("/home/me/.config/kubewatcher"));
        assert_eq!(env.journal_dir(&Runner::Native), PathBuf::from("/x/state/kubewatcher/journal"));
        assert!(TargetEnv::parse("\n").is_none());
    }

    #[test]
    fn wsl_list_is_utf16() {
        let text = "Ubuntu\r\nDebian\r\n";
        let bytes: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(parse_wsl_list(&bytes), ["Ubuntu", "Debian"]);
        assert_eq!(parse_wsl_list(b"Ubuntu\nDebian\n"), ["Ubuntu", "Debian"]);
    }
}
