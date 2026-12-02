//! What kubewatcher does, as data: the kinds it lists, the commands behind every list and
//! every action, and how each action runs (ask first? stream? take a terminal?). Both front
//! ends build on this, so a button in the desktop app and a key in the terminal UI run the
//! same command with the same safety question.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::data_structures::{FLUX_KINDS, FluxDiagnosis, FluxKind, KubeTable, Machine};
use crate::helpers::{self, argv};

// ── kinds ──────────────────────────────────────────────────────────────────

/// A Kubernetes resource kind kubewatcher lists, and which actions make sense for it.
#[derive(Debug, PartialEq, Eq)]
pub struct ResourceKind {
    pub name: &'static str,
    pub namespaced: bool,
    pub logs: bool,
    /// Shell: in the pod itself, or in one of the workload's pods.
    pub exec: bool,
    pub restart: bool,
    pub scale: bool,
    pub forward: bool,
    /// Where it is grouped in a menu.
    pub group: &'static str,
}

const NAMESPACED: ResourceKind =
    ResourceKind { name: "", namespaced: true, logs: false, exec: false, restart: false, scale: false, forward: false, group: "Workloads" };

pub const KINDS: &[ResourceKind] = &[
    ResourceKind { name: "pods", logs: true, exec: true, forward: true, ..NAMESPACED },
    ResourceKind { name: "deployments", logs: true, exec: true, restart: true, scale: true, forward: true, ..NAMESPACED },
    ResourceKind { name: "statefulsets", logs: true, exec: true, restart: true, scale: true, forward: true, ..NAMESPACED },
    ResourceKind { name: "daemonsets", logs: true, exec: true, restart: true, ..NAMESPACED },
    ResourceKind { name: "replicasets", exec: true, scale: true, ..NAMESPACED },
    ResourceKind { name: "jobs", logs: true, exec: true, ..NAMESPACED },
    ResourceKind { name: "cronjobs", ..NAMESPACED },
    ResourceKind { name: "services", forward: true, group: "Network", ..NAMESPACED },
    ResourceKind { name: "ingresses", group: "Network", ..NAMESPACED },
    ResourceKind { name: "configmaps", group: "Config", ..NAMESPACED },
    ResourceKind { name: "secrets", group: "Config", ..NAMESPACED },
    ResourceKind { name: "persistentvolumeclaims", group: "Storage", ..NAMESPACED },
    ResourceKind { name: "horizontalpodautoscalers", group: "Config", ..NAMESPACED },
    ResourceKind { name: "serviceaccounts", group: "Config", ..NAMESPACED },
    ResourceKind { name: "events", group: "Cluster", ..NAMESPACED },
    ResourceKind { name: "nodes", namespaced: false, group: "Cluster", ..NAMESPACED },
    ResourceKind { name: "namespaces", namespaced: false, group: "Cluster", ..NAMESPACED },
    ResourceKind { name: "persistentvolumes", namespaced: false, group: "Storage", ..NAMESPACED },
    ResourceKind { name: "storageclasses", namespaced: false, group: "Storage", ..NAMESPACED },
];

pub fn kind(name: &str) -> Option<&'static ResourceKind> {
    KINDS.iter().find(|k| k.name == name)
}

/// `-n <ns>` or `-A`.
pub fn scope_args(namespace: Option<&str>) -> Vec<String> {
    match namespace {
        Some(ns) => argv(&["-n", ns]),
        None => argv(&["-A"]),
    }
}

/// `argv` with `-n <ns>` appended when there is a namespace.
pub fn with_namespace(mut argv: Vec<String>, namespace: Option<&str>) -> Vec<String> {
    if let Some(ns) = namespace {
        argv.extend(["-n".into(), ns.to_string()]);
    }
    argv
}

// ── lists ──────────────────────────────────────────────────────────────────

pub fn list_contexts() -> Vec<String> {
    argv(&["kubectl", "config", "get-contexts"])
}

pub fn list_namespaces() -> Vec<String> {
    argv(&["kubectl", "get", "namespaces", "-o", "jsonpath={.items[*].metadata.name}"])
}

pub fn list_resources(kind: &ResourceKind, namespace: Option<&str>) -> Vec<String> {
    let mut command = argv(&["kubectl", "get", kind.name]);
    if kind.namespaced {
        command.extend(scope_args(namespace));
    }
    if kind.name == "events" {
        command.push("--sort-by=.lastTimestamp".into());
    } else {
        command.extend(["-o".into(), "wide".into()]);
    }
    command
}

/// Spelled out: Helm 4 removed --all, and pending is what a stuck upgrade looks like.
pub fn list_helm(namespace: Option<&str>) -> Vec<String> {
    let mut command = argv(&["helm", "list", "--deployed", "--failed", "--pending", "-o", "json"]);
    command.extend(scope_args(namespace));
    command
}

/// Flux objects usually live in flux-system, so this view is always cluster-wide.
pub fn list_flux(kind: &FluxKind) -> Vec<String> {
    let mut command = argv(&["flux", "get"]);
    command.extend(kind.get.iter().map(|s| s.to_string()));
    command.push("-A".into());
    command
}

/// What is suspended or failing, for the status shown everywhere.
pub fn flux_health() -> Vec<String> {
    argv(&["flux", "get", "all", "-A"])
}

/// Only names and namespaces: the rest of a HelmRelease can hold secret values.
pub fn list_helm_storage() -> Vec<String> {
    let fields = r#"jsonpath={range .items[*]}{.status.history[0].name}{"\t"}{.status.history[0].namespace}{"\t"}{.status.storageNamespace}{"\n"}{end}"#;
    argv(&["kubectl", "get", "helmreleases.helm.toolkit.fluxcd.io", "-A", "-o", fields])
}

/// `release<TAB>its namespace<TAB>storage namespace` lines → (release, namespace) → storage.
pub fn parse_helm_storage(text: &str) -> BTreeMap<(String, String), String> {
    text.lines()
        .filter_map(|line| {
            let mut cells = line.split('\t').map(str::trim);
            let (release, namespace, storage) = (cells.next()?, cells.next()?, cells.next()?);
            (!release.is_empty() && !storage.is_empty()).then(|| ((release.to_string(), namespace.to_string()), storage.to_string()))
        })
        .collect()
}

/// The names a list shows in one column.
pub fn column_values(table: &KubeTable, column: &str) -> Vec<String> {
    table.rows.iter().filter_map(|r| table.cell(r, column)).map(String::from).collect()
}

// ── kubeconfig files ───────────────────────────────────────────────────────

/// A kubeconfig file kubectl reads and the contexts it defines.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct KubeconfigFile {
    pub path: PathBuf,
    pub contexts: Vec<String>,
    pub current: String,
    /// Context name -> the cluster it points at.
    pub context_clusters: BTreeMap<String, String>,
    /// Cluster name -> its API server URL.
    pub servers: BTreeMap<String, String>,
}

/// `kubectl config view` of one file (secrets stay redacted).
pub fn view_kubeconfig(path: &Path) -> Vec<String> {
    argv(&["kubectl", "config", "view", &format!("--kubeconfig={}", crate::runner::target_path(path)), "-o", "json"])
}

impl KubeconfigFile {
    /// Reads the JSON of [`view_kubeconfig`].
    pub fn parse(path: PathBuf, json: &str) -> Self {
        let json: Value = serde_json::from_str(json).unwrap_or(Value::Null);
        let contexts = json["contexts"].as_array().map(|list| list.iter().filter_map(|c| c["name"].as_str().map(String::from)).collect()).unwrap_or_default();
        let current = json["current-context"].as_str().unwrap_or_default().to_string();
        // `[{name, <inner>: {<field>}}]` -> name -> field: contexts' clusters, clusters' servers.
        let pairs = |list: &str, inner: &str, field: &str| -> BTreeMap<String, String> {
            json[list]
                .as_array()
                .map(|items| items.iter().filter_map(|i| Some((i["name"].as_str()?.to_string(), i[inner][field].as_str()?.to_string()))).collect())
                .unwrap_or_default()
        };
        Self { path, contexts, current, context_clusters: pairs("contexts", "context", "cluster"), servers: pairs("clusters", "cluster", "server") }
    }
}

/// Everything known about the kubeconfig files, in kubectl's reading order.
#[derive(Clone, Debug, Default)]
pub struct Kubeconfigs(pub Vec<KubeconfigFile>);

impl Kubeconfigs {
    /// The file kubectl takes a context from: the first one that defines it.
    pub fn file_of(&self, context: &str) -> Option<&KubeconfigFile> {
        self.0.iter().find(|f| f.contexts.iter().any(|c| c == context))
    }

    /// The API server a context talks to; its cluster may sit in another file.
    pub fn server_of(&self, context: &str) -> Option<&str> {
        let cluster = self.file_of(context)?.context_clusters.get(context)?;
        self.0.iter().find_map(|f| f.servers.get(cluster)).map(String::as_str)
    }

    /// Adds SERVER (where the context points) and FILE (where it is defined) to `get-contexts`.
    pub fn add_columns(&self, table: &mut KubeTable, machine: Option<&Machine>) {
        if table.headers.is_empty() {
            return;
        }
        let extra: Vec<(String, Option<String>)> = table
            .rows
            .iter()
            .map(|row| {
                let name = table.cell(row, "NAME").unwrap_or_default();
                let server = self.server_of(name).unwrap_or_default().to_string();
                let file = machine.map(|m| self.file_of(name).map(|f| m.display(&f.path)).unwrap_or_default());
                (server, file)
            })
            .collect();
        table.headers.push("SERVER".into());
        if machine.is_some() {
            table.headers.push("FILE".into());
        }
        for (row, (server, file)) in table.rows.iter_mut().zip(extra) {
            row.push(server);
            row.extend(file);
        }
    }

    /// Files holding more than one context; only ~/.kube/config and config.d are split.
    pub fn files_to_split(&self, machine: &Machine) -> Vec<&KubeconfigFile> {
        self.0
            .iter()
            .filter(|f| f.contexts.len() > 1 && (f.path == machine.kube_config() || f.path.parent() == Some(machine.config_d().as_path())))
            .collect()
    }

    /// Why a context can't be removed by deleting its file, or the `rm` that removes it.
    pub fn remove_context(&self, name: &str, machine: &Machine) -> Result<(String, Vec<String>), String> {
        let file = self.file_of(name).ok_or_else(|| format!("no kubeconfig file defines {name}"))?;
        let shown = machine.display(&file.path);
        if file.contexts.len() > 1 {
            return Err(format!("{name} shares {shown} with other contexts; give each its own file first"));
        }
        if file.path.parent() != Some(machine.config_d().as_path()) {
            return Err(format!("{name} lives in {shown}, which stays the write target; use kubectl config delete-context"));
        }
        Ok((format!("Remove context {name} by deleting {shown}?"), argv(&["rm", &crate::runner::target_path(&file.path)])))
    }

    /// The plan for giving every context its own file: what happens, in lines to show.
    pub fn split_plan(&self, machine: &Machine, stamp: &str) -> (Vec<String>, Vec<PathBuf>) {
        let mut lines = Vec::new();
        let mut sources = Vec::new();
        for file in self.files_to_split(machine) {
            let shown = machine.display(&file.path);
            let targets: Vec<String> = file.contexts.iter().map(|c| format!("config.d/{}.yaml", helpers::context_file_name(c))).collect();
            lines.push(format!("{shown} → {}", targets.join(", ")));
            lines.push(format!("  backup first: {shown}.bak-{stamp}"));
            lines.push(if file.path == machine.kube_config() {
                "  then it keeps only current-context (kubectx/kubens write there)".to_string()
            } else {
                "  then it is deleted".to_string()
            });
            sources.push(file.path.clone());
        }
        (lines, sources)
    }
}

/// The `kubectl config` writes of a new context as one shell line; with `mask`, every
/// value of a `…-data` property (client certificate and key) is replaced by dots.
pub fn context_commands_line(commands: &[Vec<String>], mask: bool) -> String {
    let render = |argv: &Vec<String>| {
        let shown: Vec<String> =
            argv.iter().enumerate().map(|(i, arg)| if mask && i > 0 && argv[i - 1].ends_with("-data") { "••••".to_string() } else { arg.clone() }).collect();
        helpers::shell_join(&shown)
    };
    commands.iter().map(render).collect::<Vec<_>>().join(" && ")
}

// ── Flux selection ─────────────────────────────────────────────────────────

/// A Flux object in a list, also when the overview mixes all kinds.
#[derive(Clone, Debug)]
pub struct FluxSelection {
    pub kind: &'static FluxKind,
    pub name: String,
    pub namespace: Option<String>,
    pub suspended: bool,
    pub ready: String,
    pub message: String,
}

impl FluxSelection {
    /// The object in `row` of a list of `listed` (on the overview the kind comes from `kind/name`).
    pub fn from_row(listed: &'static FluxKind, table: &KubeTable, row: &[String]) -> Option<Self> {
        let cell = table.cell(row, "NAME")?;
        let (kind, name) = if listed.is_overview() {
            let (prefix, name) = cell.split_once('/')?;
            (FluxKind::by_resource(prefix)?, name)
        } else {
            (listed, cell)
        };
        Some(Self {
            kind,
            name: name.to_string(),
            namespace: table.cell(row, "NAMESPACE").map(String::from),
            suspended: table.cell(row, "SUSPENDED") == Some("True"),
            ready: table.cell(row, "READY").unwrap_or_default().to_string(),
            message: table.cell(row, "MESSAGE").unwrap_or_default().to_string(),
        })
    }

    /// What is going on with it in plain words, and the command worth running next.
    pub fn advice(&self) -> Option<(String, String)> {
        let namespace = self.namespace.as_deref();
        if self.suspended {
            let resume = format!("flux resume {} {}{}", self.kind.cli.join(" "), self.name, namespace.map(|ns| format!(" -n {ns}")).unwrap_or_default());
            return Some(("Suspended: Flux ignores it until resumed, whatever the source says.".into(), resume));
        }
        if self.ready == "True" {
            return None;
        }
        Some(match FluxDiagnosis::of(&self.message, self.kind, &self.name, namespace) {
            Some(diagnosis) => (diagnosis.meaning.to_string(), diagnosis.next),
            None => ("Not ready, for a reason kubewatcher doesn't recognize. Its events usually explain more.".into(), FluxDiagnosis::events(self.kind, &self.name, namespace)),
        })
    }
}

pub fn flux_kind(label: &str) -> Option<&'static FluxKind> {
    FLUX_KINDS.iter().find(|k| k.label == label)
}

// ── actions ────────────────────────────────────────────────────────────────

/// How an action's command runs and where its output goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunAs {
    /// Read once and shown in an output view.
    View,
    /// Streams into an output view until stopped (`logs -f`, `rollout status -w`).
    Stream,
    /// A change; the result is reported in a line.
    Change,
    /// A change with progress output worth watching.
    ChangeStream,
    /// Needs a terminal (`exec -it`, `edit`).
    Terminal,
    /// Keeps running in the background until stopped (port-forward).
    Background,
}

/// One action: the command, a title for its output, how it runs, and the question to ask
/// before it runs (every change asks).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub title: String,
    pub argv: Vec<String>,
    pub run: RunAs,
    pub confirm: Option<String>,
    /// Where the journal says it came from ("Resources ▸ delete pods/web").
    pub origin: String,
}

impl Plan {
    fn view(title: String, argv: Vec<String>, origin: String) -> Self {
        Self { title, argv, run: RunAs::View, confirm: None, origin }
    }
    fn stream(title: String, argv: Vec<String>, origin: String) -> Self {
        Self { title, argv, run: RunAs::Stream, confirm: None, origin }
    }
    fn change(question: String, argv: Vec<String>, origin: String) -> Self {
        Self { title: question.clone(), argv, run: RunAs::Change, confirm: Some(question), origin }
    }
}

/// `kubectl exec -it <pod> -- sh -c '…'`: bash when the image has it, sh otherwise.
pub fn shell_into(pod: &str, namespace: Option<&str>) -> Plan {
    let shell = "command -v bash >/dev/null 2>&1 && exec bash || exec sh";
    let mut command = with_namespace(argv(&["kubectl", "exec", "-it", pod]), namespace);
    command.extend(argv(&["--", "sh", "-c", shell]));
    Plan { title: format!("shell {pod}"), argv: command, run: RunAs::Terminal, confirm: None, origin: format!("Resources ▸ shell into pods/{pod}") }
}

/// The actions on one resource. `input` carries what a dialog asked for (replicas, ports,
/// `CONTAINER=IMAGE` pairs, `KEY=VALUE` changes). Err explains why it isn't available.
pub fn resource_action(kind: &ResourceKind, name: &str, namespace: Option<&str>, action: &str, input: &str) -> Result<Plan, String> {
    let target = format!("{}/{}", kind.name, name);
    let ns = namespace;
    let origin = |what: &str| format!("Resources ▸ {what} {target}");
    let unsupported = |what: &str| Err(format!("{what} is not available for {}", kind.name));
    Ok(match action {
        "describe" => Plan::view(format!("describe {target}"), with_namespace(argv(&["kubectl", "describe", kind.name, name]), ns), origin("describe")),
        "yaml" => Plan::view(format!("yaml {target}"), with_namespace(argv(&["kubectl", "get", kind.name, name, "-o", "yaml"]), ns), origin("yaml of")),
        "events" => {
            let selector = format!("involvedObject.name={name}");
            let command = with_namespace(argv(&["kubectl", "get", "events", "--field-selector", &selector, "--sort-by=.lastTimestamp"]), ns);
            Plan::view(format!("events {target}"), command, origin("events of"))
        }
        "logs" if kind.logs => Plan::stream(
            format!("logs {target}"),
            with_namespace(argv(&["kubectl", "logs", "-f", "--tail=500", "--timestamps", "--all-containers", "--prefix", &target]), ns),
            origin("logs of"),
        ),
        "logs" => return unsupported("logs"),
        "previous-logs" if kind.name == "pods" => Plan::view(
            format!("previous logs {target}"),
            with_namespace(argv(&["kubectl", "logs", "--previous", "--tail=500", "--timestamps", "--all-containers", "--prefix", &target]), ns),
            origin("previous logs of"),
        ),
        "previous-logs" => return unsupported("previous logs"),
        "shell" if kind.name == "pods" => shell_into(name, ns),
        "shell" => return unsupported("exec"),
        "edit" => Plan {
            title: format!("edit {target}"),
            argv: with_namespace(argv(&["kubectl", "edit", &target]), ns),
            run: RunAs::Terminal,
            confirm: None,
            origin: origin("edit"),
        },
        "delete" => Plan::change(format!("Delete {target}?"), with_namespace(argv(&["kubectl", "delete", &target]), ns), origin("delete")),
        "restart" if kind.restart => {
            Plan::change(format!("Rollout restart {target}?"), with_namespace(argv(&["kubectl", "rollout", "restart", &target]), ns), origin("rollout restart"))
        }
        "restart" => return unsupported("rollout"),
        "rollout-status" if kind.restart => {
            Plan::stream(format!("rollout status {target}"), with_namespace(argv(&["kubectl", "rollout", "status", "-w", &target]), ns), origin("rollout status of"))
        }
        "rollout-status" => return unsupported("rollout"),
        // Streamed, as flux prints "object not managed by Flux" on stderr and exits 0.
        "trace" if kind.name != "events" => {
            Plan::stream(format!("who manages {target}"), with_namespace(argv(&["flux", "trace", &target]), ns), origin("who manages"))
        }
        "trace" => return unsupported("flux trace"),
        "scale" if kind.scale => {
            input.parse::<u32>().map_err(|_| format!("'{input}' is not a replica count"))?;
            let replicas = format!("--replicas={input}");
            Plan::change(format!("Scale {target} to {input}?"), with_namespace(argv(&["kubectl", "scale", &target, &replicas]), ns), format!("Resources ▸ scale {target} to {input}"))
        }
        "scale" if kind.name == "pods" => return Err("pods aren't scaled directly: scale the Deployment or StatefulSet that owns them".into()),
        "scale" => return unsupported("scale"),
        "image" if kind.restart => {
            let pairs: Vec<&str> = input.split_whitespace().collect();
            let valid = |p: &&str| p.split_once('=').is_some_and(|(c, i)| !c.is_empty() && !i.is_empty());
            if pairs.is_empty() || !pairs.iter().all(valid) {
                return Err(format!("'{input}' should look like CONTAINER=IMAGE:TAG, e.g. web=nginx:1.27"));
            }
            let mut command = argv(&["kubectl", "set", "image", &target]);
            command.extend(pairs.iter().map(|p| p.to_string()));
            Plan::change(format!("Set image of {target}?"), with_namespace(command, ns), origin("set image of"))
        }
        "image" => return unsupported("set image"),
        "env" if kind.restart => {
            // KEY=VALUE sets, KEY- removes; a value with spaces needs the console.
            let changes: Vec<&str> = input.split_whitespace().collect();
            let valid = |c: &&str| c.split_once('=').is_some_and(|(k, _)| !k.is_empty()) || (c.len() > 1 && c.ends_with('-'));
            if changes.is_empty() || !changes.iter().all(valid) {
                return Err(format!("'{input}' should look like KEY=VALUE or KEY- (removes it)"));
            }
            let mut command = argv(&["kubectl", "set", "env", &target]);
            command.extend(changes.iter().map(|c| c.to_string()));
            Plan::change(format!("Change env of {target}?"), with_namespace(command, ns), origin("set env of"))
        }
        "env" => return unsupported("set env"),
        "port-forward" if kind.forward => {
            let valid = !input.is_empty() && input.split(':').all(|p| p.parse::<u16>().is_ok());
            if !valid {
                return Err(format!("'{input}' should look like LOCAL:REMOTE, e.g. 8080:80"));
            }
            Plan {
                title: format!("localhost:{} → {target}", input.split(':').next().unwrap_or(input)),
                argv: with_namespace(argv(&["kubectl", "port-forward", &target, input]), ns),
                run: RunAs::Background,
                confirm: None,
                origin: format!("Resources ▸ port-forward {target}"),
            }
        }
        "port-forward" => return unsupported("port-forward"),
        other => return Err(format!("unknown action {other}")),
    })
}

/// Reads for the dialogs of a resource action: current env, pull policies, pod selector.
pub fn env_list(kind: &ResourceKind, name: &str, namespace: Option<&str>) -> Vec<String> {
    with_namespace(argv(&["kubectl", "set", "env", &format!("{}/{name}", kind.name), "--list"]), namespace)
}

pub fn pull_policies(target: &str, namespace: Option<&str>) -> Vec<String> {
    with_namespace(argv(&["kubectl", "get", target, "-o", "jsonpath={.spec.template.spec.containers[*].imagePullPolicy}"]), namespace)
}

/// Flips every container between `Always` and `IfNotPresent` (all `Always` -> `IfNotPresent`).
pub fn toggle_pull_policy(target: &str, namespace: Option<&str>, current: &str) -> Result<Plan, String> {
    let policies: Vec<&str> = current.split_whitespace().collect();
    if policies.is_empty() {
        return Err(format!("{target} has no containers"));
    }
    let next = if policies.iter().all(|p| *p == "Always") { "IfNotPresent" } else { "Always" };
    let ops: Vec<String> =
        (0..policies.len()).map(|i| format!(r#"{{"op":"replace","path":"/spec/template/spec/containers/{i}/imagePullPolicy","value":"{next}"}}"#)).collect();
    let patch = format!("[{}]", ops.join(","));
    let command = with_namespace(argv(&["kubectl", "patch", target, "--type=json", "-p", &patch]), namespace);
    Ok(Plan::change(format!("Set imagePullPolicy of {target} to {next}? This rolls it out"), command, format!("Resources ▸ imagePullPolicy of {target}")))
}

/// Step one of a shell into a workload: which labels select its pods.
pub fn pod_selector(owner: &str, namespace: Option<&str>) -> Vec<String> {
    with_namespace(argv(&["kubectl", "get", owner, "-o", "jsonpath={.spec.selector.matchLabels}"]), namespace)
}

/// Step two: `{"app":"web"}` → `kubectl get pods -l app=web`.
pub fn pods_of(owner: &str, selector_json: &str, namespace: Option<&str>) -> Result<Vec<String>, String> {
    let map: serde_json::Map<String, Value> = serde_json::from_str(selector_json.trim()).unwrap_or_default();
    let labels: Vec<String> = map.iter().map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or_default())).collect();
    if labels.is_empty() {
        return Err(format!("{owner} has no matchLabels selector; pick a pod under pods instead"));
    }
    Ok(with_namespace(argv(&["kubectl", "get", "pods", "-l", &labels.join(",")]), namespace))
}

/// The actions on a Helm release. `storage` is where Flux keeps its records (Helm's `-n`).
pub fn helm_action(release: &str, namespace: Option<&str>, managed: bool, action: &str, input: &str) -> Result<Plan, String> {
    let view = |title: &str, parts: &[&str]| Plan::view(format!("{title} {release}"), with_namespace(argv(parts), namespace), format!("Helm ▸ {title} of {release}"));
    Ok(match action {
        "status" => view("status", &["helm", "status", release]),
        "values" => view("values", &["helm", "get", "values", release]),
        "all-values" => view("all values", &["helm", "get", "values", release, "--all"]),
        "manifest" => view("manifest", &["helm", "get", "manifest", release]),
        "notes" => view("notes", &["helm", "get", "notes", release]),
        "history" => view("history", &["helm", "history", release]),
        "rollback" => {
            input.parse::<u32>().map_err(|_| format!("'{input}' is not a revision"))?;
            let question = if managed {
                format!("Roll back {release} to revision {input}? Flux manages it: its next upgrade replaces a rollback. For a lasting one, change the chart or values in its source")
            } else {
                format!("Roll back {release} to revision {input}?")
            };
            Plan::change(question, with_namespace(argv(&["helm", "rollback", release, input]), namespace), format!("Helm ▸ roll back {release} to revision {input}"))
        }
        "uninstall" => {
            let question = if managed {
                format!("Uninstall helm release {release}? Flux manages it and can reinstall it: to really remove it, delete its HelmRelease from the source")
            } else {
                format!("Uninstall helm release {release}?")
            };
            Plan::change(question, with_namespace(argv(&["helm", "uninstall", release]), namespace), format!("Helm ▸ uninstall {release}"))
        }
        other => return Err(format!("unknown action {other}")),
    })
}

/// Actions on a whole Flux kind or on Flux itself.
pub fn flux_kind_action(kind: &FluxKind, namespaces: &[String], action: &str) -> Result<Plan, String> {
    Ok(match action {
        "check" => Plan::view("flux check".into(), argv(&["flux", "check"]), "Flux ▸ check".into()),
        // Streams, as each part must show even if another fails.
        "controllers" => {
            let line = "kubectl get pods -n flux-system; echo; flux stats -A; echo; flux logs -A --level=error --tail=30";
            Plan::stream("Flux controllers".into(), helpers::shell(line), "Flux ▸ controllers".into())
        }
        "suspend-all" | "resume-all" if kind.is_overview() => return Err("Suspend all and Resume all act on one whole kind: pick it first".into()),
        "suspend-all" | "resume-all" => {
            let verb = if action == "suspend-all" { "suspend" } else { "resume" };
            if namespaces.is_empty() {
                return Err(format!("no {} listed", kind.label));
            }
            let commands: Vec<String> = namespaces.iter().map(|ns| format!("flux {verb} {} --all -n {ns}", kind.cli.join(" "))).collect();
            let question = if verb == "suspend" {
                format!("Suspend ALL {} (Flux stops applying git changes for them)?", kind.label)
            } else {
                format!("Resume ALL {} (Flux re-applies git state)?", kind.label)
            };
            Plan::change(question, helpers::shell(&commands.join(" && ")), format!("Flux ▸ {verb} all {}", kind.label))
        }
        other => return Err(format!("unknown action {other}")),
    })
}

/// The actions on one Flux object.
pub fn flux_action(selected: &FluxSelection, action: &str, input: &str) -> Result<Plan, String> {
    let FluxSelection { kind, name, namespace, .. } = selected;
    let ns = namespace.as_deref();
    let object = |verb: &str| {
        let mut parts = vec!["flux", verb];
        parts.extend(kind.cli);
        parts.push(name);
        with_namespace(argv(&parts), ns)
    };
    let origin = |what: &str| format!("Flux ▸ {what} {} {name}", kind.kind);
    let is_release = kind.kind == "HelmRelease";
    let debug_kind = match kind.kind {
        "HelmRelease" => Some("helmrelease"),
        "Kustomization" => Some("kustomization"),
        _ => None,
    };
    let change_stream = |question: String, argv: Vec<String>, title: String, origin: String| Plan { title, argv, run: RunAs::ChangeStream, confirm: Some(question), origin };
    Ok(match action {
        "describe" => Plan::view(format!("describe {} {name}", kind.kind), with_namespace(argv(&["kubectl", "describe", kind.crd, name]), ns), origin("describe")),
        "yaml" => Plan::view(format!("yaml {} {name}", kind.kind), with_namespace(argv(&["kubectl", "get", kind.crd, name, "-o", "yaml"]), ns), origin("yaml of")),
        "reconcile" if kind.reconcile => {
            let mut command = object("reconcile");
            if kind.with_source {
                command.push("--with-source".into());
            }
            let question = format!("Reconcile {} {name} now? Flux applies the newest source, which can change what is running", kind.kind);
            change_stream(question, command, format!("reconcile {} {name}", kind.kind), origin("reconcile"))
        }
        "reconcile" => return Err(format!("flux has no reconcile for {} objects: they act on events", kind.kind)),
        "reset" if is_release => {
            let mut command = object("reconcile");
            command.push("--reset".into());
            change_stream(format!("Reset the failure count of {name}? Helm retries it from the start"), command, format!("reset {name}"), origin("reset"))
        }
        "force" if is_release => {
            let mut command = object("reconcile");
            command.push("--force".into());
            change_stream(format!("Force an install or upgrade of {name}, even if nothing changed? Its pods may restart"), command, format!("force {name}"), origin("force"))
        }
        "reset" | "force" => return Err("--reset and --force only exist for HelmReleases".into()),
        "values" | "history" | "status" => {
            let debug_kind = debug_kind.ok_or("flux debug only works for HelmReleases and Kustomizations")?;
            let flag = match action {
                "history" => "--show-history",
                "status" => "--show-status",
                _ if is_release => "--show-values",
                _ => "--show-vars",
            };
            let command = with_namespace(argv(&["flux", "debug", debug_kind, name, flag]), ns);
            Plan::view(format!("{name} {}", flag.trim_start_matches("--show-")), command, origin(flag.trim_start_matches("--show-")))
        }
        "chain" => Plan::view(
            format!("what {} {name} depends on", kind.kind),
            with_namespace(argv(&["kubectl", "get", kind.crd, name, "-o", crate::data_structures::CHAIN_JSONPATH]), ns),
            format!("Flux ▸ what {} {name} depends on", kind.kind),
        ),
        "diff" if kind.kind == "Kustomization" => {
            if input.is_empty() {
                return Err("enter the local path of the folder this Kustomization applies".into());
            }
            let path = format!("--path={input}");
            // Streams: flux exits 1 when there are differences, which is the useful answer.
            Plan::stream(format!("diff {name} ⇄ {input}"), with_namespace(argv(&["flux", "diff", "kustomization", name, &path, "--progress-bar=false"]), ns), origin("diff"))
        }
        "diff" => return Err("flux diff only works for Kustomizations".into()),
        "suspend" => Plan::change(format!("Suspend {} {name}? Flux stops applying git changes to it", kind.kind), object("suspend"), origin("suspend")),
        "resume" => Plan::change(format!("Resume {} {name}? Flux re-applies git state", kind.kind), object("resume"), origin("resume")),
        "events" => {
            let target = format!("{}/{name}", kind.kind);
            Plan::view(format!("events {target}"), with_namespace(argv(&["flux", "events", "--for", &target]), ns), origin("events of"))
        }
        "logs" => {
            let kind_flag = format!("--kind={}", kind.kind);
            let name_flag = format!("--name={name}");
            Plan::stream(format!("flux logs {} {name}", kind.kind), with_namespace(argv(&["flux", "logs", "--follow", "--tail=200", &kind_flag, &name_flag]), ns), origin("logs of"))
        }
        "tree" if kind.tree => Plan::view(format!("tree {name}"), with_namespace(argv(&["flux", "tree", "kustomization", name]), ns), origin("tree of")),
        "tree" => return Err("flux tree only works for kustomizations".into()),
        other => return Err(format!("unknown action {other}")),
    })
}

/// Actions on a context.
pub fn context_action(name: &str, action: &str) -> Result<Plan, String> {
    Ok(match action {
        "use" => Plan { title: format!("switch to {name}"), argv: argv(&["kubectl", "config", "use-context", name]), run: RunAs::Change, confirm: None, origin: format!("Contexts ▸ switch to {name}") },
        "info" => Plan::view("cluster-info".into(), argv(&["kubectl", "cluster-info"]), "Contexts ▸ cluster-info".into()),
        "version" => Plan::view("version".into(), argv(&["kubectl", "version"]), "Contexts ▸ version".into()),
        other => return Err(format!("unknown action {other}")),
    })
}

/// How a line typed into the command prompt runs: `!cmd` and `-it`/`edit` take a terminal,
/// `watch [-n N] cmd` re-runs every N seconds, `-f`/`-w` stream, anything else runs once.
#[derive(Clone, Debug, PartialEq)]
pub enum Typed {
    Terminal(Vec<String>),
    Watch { argv: Vec<String>, every: std::time::Duration, title: String },
    Stream { argv: Vec<String>, title: String },
    Once { argv: Vec<String>, title: String },
}

pub fn typed_command(line: &str, default_watch: std::time::Duration) -> Result<Typed, String> {
    let line = line.trim();
    if let Some(rest) = line.strip_prefix('!') {
        return Ok(Typed::Terminal(helpers::shell(&helpers::expand_alias(rest.trim()))));
    }
    let expanded = helpers::expand_alias(line);
    let tokens: Vec<&str> = expanded.split_whitespace().collect();
    let interactive = (tokens.first() == Some(&"kubectl") && tokens.contains(&"edit")) || tokens.iter().any(|t| matches!(*t, "-it" | "-ti" | "--tty" | "-i" | "--stdin"));
    if interactive {
        return Ok(Typed::Terminal(helpers::shell(&expanded)));
    }
    if tokens.first() == Some(&"watch") {
        let (every, skip) = match (tokens.get(1), tokens.get(2).and_then(|n| n.parse::<f64>().ok())) {
            (Some(&"-n"), Some(secs)) => (std::time::Duration::from_secs_f64(secs.max(0.5)), 3),
            _ => (default_watch, 1),
        };
        let command = tokens.get(skip..).map(|t| t.join(" ")).unwrap_or_default();
        if command.is_empty() {
            return Err("usage: watch [-n SECONDS] <command>".into());
        }
        return Ok(Typed::Watch { title: format!("typed: watch {command}"), argv: helpers::shell(&command), every });
    }
    let stream = tokens.iter().any(|t| matches!(*t, "-f" | "--follow" | "-w" | "--watch"));
    let title = format!("typed: {expanded}");
    Ok(if stream { Typed::Stream { argv: helpers::shell(&expanded), title } } else { Typed::Once { argv: helpers::shell(&expanded), title } })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::helpers::shell_join;

    fn deployments() -> &'static ResourceKind {
        kind("deployments").unwrap()
    }

    #[test]
    fn lists_scope_by_namespace() {
        assert_eq!(shell_join(&list_resources(kind("pods").unwrap(), Some("shop"))), "kubectl get pods -n shop -o wide");
        assert_eq!(shell_join(&list_resources(kind("events").unwrap(), None)), "kubectl get events -A --sort-by=.lastTimestamp");
        assert_eq!(shell_join(&list_resources(kind("nodes").unwrap(), Some("shop"))), "kubectl get nodes -o wide");
        assert_eq!(shell_join(&list_helm(None)), "helm list --deployed --failed --pending -o json -A");
        assert_eq!(shell_join(&list_flux(flux_kind("helmreleases").unwrap())), "flux get helmreleases -A");
        let storage = parse_helm_storage("web\tapps\tflux-system\n\t\t\n");
        assert_eq!(storage.get(&("web".into(), "apps".into())).map(String::as_str), Some("flux-system"));
        assert_eq!(storage.len(), 1);
    }

    #[test]
    fn resource_actions_ask_before_changes_and_check_input() {
        let delete = resource_action(deployments(), "web", Some("apps"), "delete", "").unwrap();
        assert_eq!(delete.confirm.as_deref(), Some("Delete deployments/web?"));
        assert_eq!(shell_join(&delete.argv), "kubectl delete deployments/web -n apps");
        let logs = resource_action(deployments(), "web", Some("apps"), "logs", "").unwrap();
        assert_eq!(logs.run, RunAs::Stream);
        assert!(logs.argv.contains(&"--timestamps".to_string()));
        assert!(resource_action(deployments(), "web", None, "scale", "x").unwrap_err().contains("not a replica count"));
        assert_eq!(shell_join(&resource_action(deployments(), "web", None, "scale", "5").unwrap().argv), "kubectl scale deployments/web --replicas=5");
        assert!(resource_action(kind("pods").unwrap(), "p", None, "scale", "2").unwrap_err().starts_with("pods aren't scaled"));
        assert!(resource_action(kind("services").unwrap(), "s", None, "logs", "").unwrap_err().contains("not available for services"));
        assert_eq!(resource_action(kind("pods").unwrap(), "p", None, "shell", "").unwrap().run, RunAs::Terminal);
        assert!(resource_action(deployments(), "web", None, "image", "nginx").is_err());
        assert!(resource_action(deployments(), "web", None, "env", "A=1 B-").is_ok());
        assert_eq!(resource_action(deployments(), "web", None, "port-forward", "8080:80").unwrap().title, "localhost:8080 → deployments/web");
        let toggle = toggle_pull_policy("deployments/web", None, "Always Always").unwrap();
        assert!(toggle.confirm.unwrap().contains("IfNotPresent"));
        assert_eq!(shell_join(&pods_of("deployments/web", r#"{"app":"web"}"#, Some("a")).unwrap()), "kubectl get pods -l app=web -n a");
        assert!(pods_of("deployments/web", "", None).is_err());
    }

    #[test]
    fn helm_and_flux_actions_warn_about_flux() {
        let rollback = helm_action("web", Some("flux-system"), true, "rollback", "3").unwrap();
        assert!(rollback.confirm.unwrap().contains("Flux manages it"));
        assert_eq!(shell_join(&rollback.argv), "helm rollback web 3 -n flux-system");
        let cells = |c: &[&str]| c.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let table = KubeTable {
            headers: cells(&["NAMESPACE", "NAME", "REVISION", "SUSPENDED", "READY", "MESSAGE"]),
            rows: vec![cells(&["apps", "helmrelease/web", "1", "False", "False", "install retries exhausted"])],
        };
        let selected = FluxSelection::from_row(&FLUX_KINDS[0], &table, &table.rows[0]).unwrap();
        assert_eq!(selected.kind.kind, "HelmRelease");
        let reset = flux_action(&selected, "reset", "").unwrap();
        assert_eq!(shell_join(&reset.argv), "flux reconcile helmrelease web -n apps --reset");
        assert_eq!(reset.run, RunAs::ChangeStream);
        assert!(flux_action(&selected, "diff", "./x").is_err());
        let all = flux_kind_action(flux_kind("kustomizations").unwrap(), &["a".into(), "b".into()], "suspend-all").unwrap();
        assert_eq!(all.argv[2], "flux suspend kustomization --all -n a && flux suspend kustomization --all -n b");
        assert!(flux_kind_action(&FLUX_KINDS[0], &[], "suspend-all").is_err());
    }

    #[test]
    fn typed_lines_pick_how_they_run() {
        let watch = std::time::Duration::from_secs(2);
        assert!(matches!(typed_command("!k9s", watch), Ok(Typed::Terminal(_))));
        assert!(matches!(typed_command("kubectl exec -it web -- sh", watch), Ok(Typed::Terminal(_))));
        assert!(matches!(typed_command("klf web", watch), Ok(Typed::Stream { .. })));
        let Ok(Typed::Watch { every, .. }) = typed_command("watch -n 5 kubectl get pods", watch) else { panic!() };
        assert_eq!(every.as_secs(), 5);
        assert!(typed_command("watch", watch).is_err());
        assert!(matches!(typed_command("kgp", watch), Ok(Typed::Once { .. })));
    }

    #[test]
    fn context_lines_mask_secrets() {
        let commands = vec![argv(&["kubectl", "config", "set-credentials", "x", "--client-key-data", "SECRET"])];
        assert!(!context_commands_line(&commands, true).contains("SECRET"));
        assert!(context_commands_line(&commands, false).contains("SECRET"));
    }
}
