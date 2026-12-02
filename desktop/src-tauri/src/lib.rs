//! kubewatcher desktop: the commands the frontend calls. Lists, actions and their safety
//! questions come from `kubewatcher_core::ops`; this file only runs them, journals them and
//! hands the results over. On Windows every command runs inside WSL.

mod diag;
mod procs;
mod session;

use std::fs;

use kubewatcher_core::data_structures::cheatsheet::all_entries;
use kubewatcher_core::data_structures::flux_form::templates;
use kubewatcher_core::data_structures::{
    COMPLETION_KINDS, ContextForm, EntryView, Experiment, FLUX_KINDS, FluxChain, FluxForm, FluxHealth, FluxKind, K3sForm, KubeTable, RunMode, Tool, ToolKind,
};
use kubewatcher_core::edit;
use kubewatcher_core::helpers::{self, argv};
use kubewatcher_core::ops::{self, FluxSelection, KubeconfigFile, Kubeconfigs, Plan, RunAs};
use kubewatcher_core::runner;
use procs::{Forward, Procs};
use serde::{Deserialize, Serialize};
use session::{DesktopSettings, Environment, Session, Table};
use tauri::{AppHandle, Emitter, Manager, State};

type Res<T> = Result<T, String>;

// ── environment ────────────────────────────────────────────────────────────

fn settings_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("settings.json"))
}

fn load_settings(app: &AppHandle) -> DesktopSettings {
    settings_file(app).and_then(|p| fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

/// Connects to where the tools run (WSL on Windows) and reports what was found.
#[tauri::command]
fn start(app: AppHandle, session: State<Session>) -> Environment {
    let settings = load_settings(&app);
    session.start(Some(settings.distro))
}

/// Switches the WSL distribution and remembers it.
#[tauri::command]
fn set_distro(app: AppHandle, session: State<Session>, distro: String) -> Res<Environment> {
    if let Some(path) = settings_file(&app) {
        let _ = fs::create_dir_all(path.parent().unwrap_or(&path));
        let text = serde_json::to_string_pretty(&DesktopSettings { distro: distro.clone() }).map_err(|e| e.to_string())?;
        fs::write(&path, text).map_err(|e| e.to_string())?;
    }
    if session.experiment.lock().unwrap().is_some() {
        return Err("an experiment is running on this cluster: finish it first".into());
    }
    Ok(session.start(Some(distro)))
}

// ── tooling ────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ToolRow {
    name: &'static str,
    installed: String,
    latest: String,
    location: String,
    state: &'static str,
    needs_install: bool,
    problem: Option<String>,
}

fn tool_rows(session: &Session) -> Vec<ToolRow> {
    let Some(machine) = session.machine() else { return Vec::new() };
    session
        .tools
        .lock()
        .unwrap()
        .iter()
        .map(|t| {
            let row = t.row(&machine);
            ToolRow {
                name: t.name(),
                installed: row[1].clone(),
                latest: row[2].clone(),
                location: row[3].clone(),
                state: t.state(&machine),
                needs_install: t.needs_install(&machine),
                problem: t.problem.clone(),
            }
        })
        .collect()
}

/// Checks what is installed, reads the installed versions and, with `latest`, the newest releases.
#[tauri::command]
async fn tooling(session: State<'_, Session>, latest: bool) -> Res<Vec<ToolRow>> {
    let Some(machine) = session.machine() else { return Ok(Vec::new()) };
    let count = session.tools.lock().unwrap().len();
    for row in 0..count {
        let (version, newest) = {
            let mut tools = session.tools.lock().unwrap();
            tools[row].check(&machine);
            let newest = (latest || tools[row].latest.is_none()).then(|| tools[row].latest_argv()).flatten();
            (tools[row].version_argv(), newest)
        };
        if let Some(argv) = version {
            let result = session.read(&argv, "Tooling ▸ installed version", true);
            let mut tools = session.tools.lock().unwrap();
            match result {
                Ok(text) => tools[row].installed = helpers::first_version(&text),
                Err(e) => tools[row].problem = Some(e),
            }
        }
        if let Some(argv) = newest {
            let result = session.read(&argv, "Tooling ▸ latest release", true);
            let mut tools = session.tools.lock().unwrap();
            match result {
                Ok(text) => {
                    tools[row].latest = Tool::parse_latest(&text);
                    tools[row].problem = None;
                }
                Err(e) => tools[row].problem = Some(e),
            }
        }
    }
    Ok(tool_rows(&session))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallPlan {
    title: String,
    lines: Vec<String>,
    command: Option<Vec<String>>,
    shell: bool,
}

/// What installing these tools does: the exact commands, plus the rc edit for the shell wiring.
#[tauri::command]
fn plan_install(session: State<Session>, names: Vec<String>) -> Res<InstallPlan> {
    let machine = session.machine().ok_or("no home directory: nothing can be installed")?;
    let tools = session.tools.lock().unwrap();
    let chosen: Vec<&Tool> = tools.iter().filter(|t| names.iter().any(|n| n == t.name())).collect();
    let mut commands = Vec::new();
    let mut shell = false;
    for tool in &chosen {
        if tool.kind == ToolKind::Shell {
            shell = true;
            continue;
        }
        commands.push(tool.install_command(&machine).map_err(|e| format!("{}: {e}", tool.name()))?);
    }
    let names = chosen.iter().map(|t| t.name()).collect::<Vec<_>>().join(", ");
    let command = (!commands.is_empty()).then(|| helpers::shell(&commands.join(" && ")));
    let mut lines = Vec::new();
    if shell {
        let rc = machine.display(&machine.rc_file());
        lines.push(format!("kubewatcher writes its block into {rc}: kubeconfig_rebuild, ~/.local/bin on PATH, kx, kns"));
        lines.push(if machine.has_oh_my_zsh() { "and adds kubectl to oh-my-zsh's plugins=(…) for kgp, klf, …".into() } else { "and the aliases k, kgp, kgs, kgd, kgn, kl, kd".into() });
    }
    if let Some(argv) = &command {
        lines.extend(helpers::shell_join(argv).split(" && ").map(|part| format!("$ {part}")));
    }
    Ok(InstallPlan { title: format!("Install {names}?"), lines, command, shell })
}

/// Writes kubewatcher's rc block (unless devsetup's is there) and the oh-my-zsh plugin.
#[tauri::command]
fn write_shell_wiring(session: State<Session>) -> Res<String> {
    let machine = session.machine().ok_or("no home directory")?;
    let rc = machine.rc_file();
    let text = fs::read_to_string(&rc).unwrap_or_default();
    let outcome = match Tool::wired_rc(&machine, &text) {
        None => Ok("already wired".to_string()),
        Some(wired) => fs::write(&rc, wired).map(|()| "block written".to_string()).map_err(|e| e.to_string()),
    };
    let shown = helpers::shell(&format!("# kubewatcher: write its block into {}", runner::target_path(&rc)));
    let rc = machine.display(&rc);
    session.step(shown, "Tooling ▸ shell wiring", outcome).map(|_| format!("Shell wired in {rc}: open a new shell or run `source {rc}`"))
}

// ── lists ──────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Contexts {
    table: Table,
    current: String,
    namespace: Option<String>,
    split_lines: Vec<String>,
}

#[tauri::command]
async fn list_contexts(session: State<'_, Session>) -> Res<Contexts> {
    let files = session.rebuild_kubeconfig();
    let text = session.read(&ops::list_contexts(), "Contexts ▸ list contexts", true)?;
    let mut table = KubeTable::parse(&text);
    let mut kubeconfigs = Vec::new();
    for path in files.into_iter().filter(|p| p.is_file()) {
        let argv = ops::view_kubeconfig(&path);
        let result = session.read(&argv, "Contexts ▸ which file holds which context", true);
        kubeconfigs.push(KubeconfigFile::parse(path, result.as_deref().unwrap_or("null")));
    }
    let kubeconfigs = Kubeconfigs(kubeconfigs);
    let machine = session.machine();
    kubeconfigs.add_columns(&mut table, machine.as_ref());
    let split_lines = machine.as_ref().map(|m| kubeconfigs.split_plan(m, "<time>").0).unwrap_or_default();
    *session.kubeconfigs.lock().unwrap() = kubeconfigs;
    let row = table.rows.iter().find(|r| table.cell(r, "CURRENT") == Some("*"));
    let current = row.and_then(|r| table.cell(r, "NAME")).unwrap_or_default().to_string();
    let namespace = row.and_then(|r| table.cell(r, "NAMESPACE")).filter(|n| !n.is_empty()).map(String::from);
    session.completer.lock().unwrap().contexts = ops::column_values(&table, "NAME");
    Ok(Contexts { table: table.into(), current, namespace, split_lines })
}

#[tauri::command]
async fn list_namespaces(session: State<'_, Session>) -> Res<Vec<String>> {
    let text = session.read(&ops::list_namespaces(), "list namespaces (picker/completion)", true)?;
    let mut names: Vec<String> = text.split_whitespace().map(String::from).collect();
    names.sort();
    session.completer.lock().unwrap().namespaces = names.clone();
    Ok(names)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KindInfo {
    name: &'static str,
    group: &'static str,
    namespaced: bool,
    logs: bool,
    exec: bool,
    restart: bool,
    scale: bool,
    forward: bool,
}

#[tauri::command]
fn kinds() -> Vec<KindInfo> {
    ops::KINDS
        .iter()
        .map(|k| KindInfo { name: k.name, group: k.group, namespaced: k.namespaced, logs: k.logs, exec: k.exec, restart: k.restart, scale: k.scale, forward: k.forward })
        .collect()
}

#[derive(Serialize)]
struct Listed {
    table: Table,
    command: String,
}

#[tauri::command]
async fn list_resources(session: State<'_, Session>, kind: String, namespace: Option<String>, auto: bool) -> Res<Listed> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    let argv = ops::list_resources(kind, namespace.as_deref());
    let text = session.read(&argv, &format!("Resources ▸ list {}", kind.name), auto)?;
    Ok(Listed { table: KubeTable::parse(&text).into(), command: helpers::shell_join(&argv) })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HelmList {
    table: Table,
    command: String,
    /// Per row: where Flux keeps its records, if Flux manages it.
    storage: Vec<Option<String>>,
    storage_namespaces: Vec<String>,
}

#[tauri::command]
async fn list_helm(session: State<'_, Session>, namespace: Option<String>, auto: bool) -> Res<HelmList> {
    let argv = ops::list_helm(namespace.as_deref());
    let text = session.read(&argv, "Helm ▸ list releases", auto)?;
    let table = KubeTable::from_helm_json(&text)?;
    // Fails on clusters without Flux, which simply means nothing is managed.
    let storage_map = session.read(&ops::list_helm_storage(), "Helm ▸ which releases Flux manages", true).map(|t| ops::parse_helm_storage(&t)).unwrap_or_default();
    let storage = table
        .rows
        .iter()
        .map(|r| storage_map.get(&(table.cell(r, "NAME").unwrap_or_default().to_string(), table.cell(r, "NAMESPACE").unwrap_or_default().to_string())).cloned())
        .collect();
    let mut storage_namespaces: Vec<String> = storage_map.values().cloned().collect();
    storage_namespaces.sort();
    storage_namespaces.dedup();
    session.completer.lock().unwrap().releases = ops::column_values(&table, "NAME");
    Ok(HelmList { table: table.into(), command: helpers::shell_join(&argv), storage, storage_namespaces })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FluxKindInfo {
    label: &'static str,
    kind: &'static str,
    card: &'static str,
    controller: &'static str,
    overview: bool,
    reconcile: bool,
    tree: bool,
}

#[tauri::command]
fn flux_kinds() -> Vec<FluxKindInfo> {
    FLUX_KINDS
        .iter()
        .map(|k| FluxKindInfo { label: k.label, kind: k.kind, card: k.card, controller: k.controller, overview: k.is_overview(), reconcile: k.reconcile, tree: k.tree })
        .collect()
}

/// A Flux object as the frontend keeps it, enough to rebuild the selection.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FluxRef {
    kind: String,
    name: String,
    namespace: Option<String>,
    suspended: bool,
    ready: String,
    message: String,
    advice: Option<(String, String)>,
}

impl FluxRef {
    fn selection(&self) -> Res<FluxSelection> {
        let kind: &'static FluxKind = FLUX_KINDS.iter().find(|k| !k.is_overview() && k.kind == self.kind).ok_or("unknown Flux kind")?;
        Ok(FluxSelection { kind, name: self.name.clone(), namespace: self.namespace.clone(), suspended: self.suspended, ready: self.ready.clone(), message: self.message.clone() })
    }
}

#[derive(Serialize)]
struct FluxList {
    table: Table,
    command: String,
    refs: Vec<Option<FluxRef>>,
}

#[tauri::command]
async fn list_flux(session: State<'_, Session>, label: String, problems_only: bool, auto: bool) -> Res<FluxList> {
    let kind = ops::flux_kind(&label).ok_or("unknown Flux kind")?;
    let argv = ops::list_flux(kind);
    let result = kind.list_result(session.read(&argv, &format!("Flux ▸ list {}", kind.label), auto));
    let table = if kind.is_overview() { FluxHealth::parse(&result?).table(problems_only) } else { KubeTable::parse(&result?) };
    let refs = table
        .rows
        .iter()
        .map(|row| {
            FluxSelection::from_row(kind, &table, row).map(|s| FluxRef {
                advice: s.advice(),
                kind: s.kind.kind.to_string(),
                name: s.name,
                namespace: s.namespace,
                suspended: s.suspended,
                ready: s.ready,
                message: s.message,
            })
        })
        .collect();
    let names = ops::column_values(&table, "NAME");
    session.completer.lock().unwrap().flux_names = names.iter().map(|n| n.rsplit('/').next().unwrap_or(n).to_string()).collect();
    Ok(FluxList { table: table.into(), command: helpers::shell_join(&argv), refs })
}

#[derive(Serialize)]
struct Health {
    suspended: Vec<String>,
    failing: Vec<String>,
}

/// What is suspended or failing, for the status shown on every page.
#[tauri::command]
async fn flux_health(session: State<'_, Session>) -> Res<Health> {
    let text = session.read(&ops::flux_health(), "Flux ▸ what is suspended or failing", true).unwrap_or_default();
    let health = FluxHealth::parse(&text);
    Ok(Health { suspended: health.suspended().into_iter().map(String::from).collect(), failing: health.failing().into_iter().map(String::from).collect() })
}

#[derive(Serialize)]
struct ChainLink {
    role: String,
    kind: String,
    name: String,
    namespace: String,
    label: Option<&'static str>,
}

/// What a Flux object depends on (its source, dependsOn, …).
#[tauri::command]
async fn flux_chain(session: State<'_, Session>, object: FluxRef) -> Res<Vec<ChainLink>> {
    let selection = object.selection()?;
    let plan = ops::flux_action(&selection, "chain", "")?;
    let text = session.read(&plan.argv, &plan.origin, false)?;
    let chain = FluxChain::parse(&text, selection.kind.kind, &selection.name, selection.namespace.as_deref().unwrap_or_default());
    Ok(chain
        .links
        .into_iter()
        .map(|l| {
            let label = FluxKind::index_of(&l.kind).map(|i| FLUX_KINDS[i].label);
            ChainLink { role: l.role.to_string(), kind: l.kind, name: l.name, namespace: l.namespace, label }
        })
        .collect())
}

// ── actions ────────────────────────────────────────────────────────────────

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanDto {
    title: String,
    argv: Vec<String>,
    command: String,
    run: String,
    confirm: Option<String>,
    origin: String,
}

impl From<Plan> for PlanDto {
    fn from(plan: Plan) -> Self {
        let run = match plan.run {
            RunAs::View => "view",
            RunAs::Stream => "stream",
            RunAs::Change => "change",
            RunAs::ChangeStream => "change-stream",
            RunAs::Terminal => "terminal",
            RunAs::Background => "background",
        };
        Self { command: helpers::shell_join(&plan.argv), title: plan.title, argv: plan.argv, run: run.into(), confirm: plan.confirm, origin: plan.origin }
    }
}

#[tauri::command]
fn plan_resource(kind: String, name: String, namespace: Option<String>, action: String, input: String) -> Res<PlanDto> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    ops::resource_action(kind, &name, namespace.as_deref(), &action, input.trim()).map(Into::into)
}

#[tauri::command]
fn plan_helm(release: String, namespace: Option<String>, managed: bool, action: String, input: String) -> Res<PlanDto> {
    ops::helm_action(&release, namespace.as_deref(), managed, &action, input.trim()).map(Into::into)
}

#[tauri::command]
fn plan_flux(object: FluxRef, action: String, input: String) -> Res<PlanDto> {
    ops::flux_action(&object.selection()?, &action, input.trim()).map(Into::into)
}

#[tauri::command]
fn plan_flux_kind(label: String, namespaces: Vec<String>, action: String) -> Res<PlanDto> {
    let kind = ops::flux_kind(&label).ok_or("unknown Flux kind")?;
    ops::flux_kind_action(kind, &namespaces, &action).map(Into::into)
}

#[tauri::command]
fn plan_context(session: State<Session>, name: String, action: String) -> Res<PlanDto> {
    if action == "use" && session.experiment.lock().unwrap().is_some() {
        let label = session.experiment.lock().unwrap().as_ref().map(Experiment::label).unwrap_or_default();
        return Err(format!("{label} is suspended on this cluster: finish the experiment first"));
    }
    if action == "remove" {
        let machine = session.machine().ok_or("no home directory")?;
        let (question, argv) = session.kubeconfigs.lock().unwrap().remove_context(&name, &machine)?;
        return Ok(Plan { title: question.clone(), argv, run: RunAs::Change, confirm: Some(question), origin: format!("Contexts ▸ remove {name}") }.into());
    }
    ops::context_action(&name, &action).map(Into::into)
}

/// A line typed into the console: how it runs.
#[tauri::command]
fn plan_typed(line: String) -> Res<PlanDto> {
    let origin = "typed in the console".to_string();
    Ok(match ops::typed_command(&line, std::time::Duration::from_secs(2))? {
        ops::Typed::Terminal(argv) => Plan { title: line.trim().to_string(), argv, run: RunAs::Terminal, confirm: None, origin },
        ops::Typed::Watch { argv, title, every } => {
            // The frontend re-runs a "view" on the interval in the title's suffix.
            Plan { title: format!("{title} ·{}s", every.as_secs_f64()), argv, run: RunAs::View, confirm: None, origin }
        }
        ops::Typed::Stream { argv, title } => Plan { title, argv, run: RunAs::Stream, confirm: None, origin },
        ops::Typed::Once { argv, title } => Plan { title, argv, run: RunAs::View, confirm: None, origin },
    }
    .into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Ran {
    ok: bool,
    output: String,
}

/// Runs a read or a change to completion (already confirmed by the user).
#[tauri::command]
async fn run_once(session: State<'_, Session>, plan: PlanDto, auto: bool) -> Res<Ran> {
    let result = session.read(&plan.argv, &plan.origin, auto);
    Ok(match result {
        Ok(output) => Ran { ok: true, output },
        Err(output) => Ran { ok: false, output },
    })
}

/// Starts a stream; lines arrive as `stream-line` events.
#[tauri::command]
fn run_stream(app: AppHandle, window: tauri::WebviewWindow, session: State<Session>, procs: State<Procs>, plan: PlanDto) -> Res<u64> {
    let journal = session.journal.lock().unwrap().record(&plan.argv, &plan.origin, RunMode::Stream, false);
    let app2 = app.clone();
    procs.stream(
        &app,
        window.label(),
        &plan.argv,
        Box::new(move |outcome| {
            let session = app2.state::<Session>();
            let mut journal_lock = session.journal.lock().unwrap();
            match outcome {
                Ok(()) => journal_lock.finish(journal, true, "stream ended"),
                Err(e) => journal_lock.finish(journal, false, &e),
            }
        }),
    )
}

#[tauri::command]
fn stop_stream(procs: State<Procs>, id: u64) {
    procs.stop_stream(id);
}

#[tauri::command]
fn start_forward(session: State<Session>, procs: State<Procs>, plan: PlanDto) -> Res<Forward> {
    let journal = session.journal.lock().unwrap().record(&plan.argv, &plan.origin, RunMode::Background, false);
    procs.forward(&plan.argv, plan.title.clone(), journal).inspect_err(|e| session.journal.lock().unwrap().finish(journal, false, e))
}

#[derive(Serialize)]
struct Forwards {
    running: Vec<Forward>,
    ended: Vec<(Forward, String)>,
}

#[tauri::command]
fn forwards(session: State<Session>, procs: State<Procs>) -> Forwards {
    let (running, ended) = procs.reap_forwards();
    for (forward, message) in &ended {
        session.journal.lock().unwrap().finish(forward.journal, false, message);
    }
    Forwards { running, ended }
}

#[tauri::command]
fn stop_forward(session: State<Session>, procs: State<Procs>, id: u64) -> Option<String> {
    let forward = procs.stop_forward(id)?;
    session.journal.lock().unwrap().finish(forward.journal, true, "stopped by you");
    Some(forward.label)
}

/// Opens a terminal for a command that needs one; output arrives as `pty-data`.
#[tauri::command]
fn run_terminal(app: AppHandle, session: State<Session>, procs: State<Procs>, plan: PlanDto, cols: u16, rows: u16) -> Res<u64> {
    let journal = session.journal.lock().unwrap().record(&plan.argv, &plan.origin, RunMode::Interactive, false);
    let app2 = app.clone();
    procs.terminal(
        &app,
        &plan.argv,
        cols,
        rows,
        None,
        Box::new(move |outcome| {
            let session = app2.state::<Session>();
            let mut journal_lock = session.journal.lock().unwrap();
            match outcome {
                Ok(_) => journal_lock.finish(journal, true, "terminal closed"),
                Err(e) => journal_lock.finish(journal, false, &e),
            }
        }),
    )
}

#[tauri::command]
fn terminal_write(procs: State<Procs>, id: u64, data: String) -> Res<()> {
    procs.write(id, &data)
}

#[tauri::command]
fn terminal_resize(procs: State<Procs>, id: u64, cols: u16, rows: u16) {
    procs.resize(id, cols, rows);
}

#[tauri::command]
fn terminal_close(procs: State<Procs>, id: u64) {
    procs.close(id);
}

// ── dialogs that read first ────────────────────────────────────────────────

/// `kubectl set env --list`: what the env dialog shows next to the change.
#[tauri::command]
async fn env_list(session: State<'_, Session>, kind: String, name: String, namespace: Option<String>) -> Res<Vec<String>> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    let text = session.read(&ops::env_list(kind, &name, namespace.as_deref()), &format!("Resources ▸ env of {}/{name}", kind.name), false)?;
    Ok(text.lines().filter(|l| !l.trim().is_empty() && !l.starts_with('#')).map(String::from).collect())
}

/// Reads the pull policies, then plans the flip.
#[tauri::command]
async fn plan_pull_policy(session: State<'_, Session>, kind: String, name: String, namespace: Option<String>) -> Res<PlanDto> {
    let target = format!("{kind}/{name}");
    let text = session.read(&ops::pull_policies(&target, namespace.as_deref()), &format!("Resources ▸ imagePullPolicy of {target}"), false)?;
    ops::toggle_pull_policy(&target, namespace.as_deref(), &text).map(Into::into)
}

#[derive(Serialize)]
struct Pod {
    name: String,
    status: String,
}

/// The pods behind a workload, to pick one to open a shell in.
#[tauri::command]
async fn workload_pods(session: State<'_, Session>, kind: String, name: String, namespace: Option<String>) -> Res<Vec<Pod>> {
    let owner = format!("{kind}/{name}");
    let origin = format!("Resources ▸ shell: pods of {owner}");
    let selector = session.read(&ops::pod_selector(&owner, namespace.as_deref()), &origin, false)?;
    let argv = ops::pods_of(&owner, &selector, namespace.as_deref())?;
    let table = KubeTable::parse(&session.read(&argv, &origin, false)?);
    let pods: Vec<Pod> = table
        .rows
        .iter()
        .filter_map(|r| Some(Pod { name: table.cell(r, "NAME")?.to_string(), status: table.cell(r, "STATUS").unwrap_or_default().to_string() }))
        .collect();
    if pods.is_empty() {
        return Err(format!("{owner} has no pods"));
    }
    Ok(pods)
}

#[tauri::command]
fn plan_shell(pod: String, namespace: Option<String>) -> PlanDto {
    ops::shell_into(&pod, namespace.as_deref()).into()
}

// ── contexts ───────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ContextPreview {
    file: String,
    masked: String,
}

fn context_file(session: &Session, name: &str) -> Res<std::path::PathBuf> {
    let machine = session.machine().ok_or("no home directory")?;
    Ok(helpers::context_file_path(&machine.config_d(), name))
}

/// What adding this context writes, with secrets masked; Err says what is missing.
#[tauri::command]
fn preview_context(session: State<Session>, fields: [String; 5]) -> Res<ContextPreview> {
    let form = ContextForm::with_values(fields);
    let file = context_file(&session, form.name())?;
    let commands = form.commands(&file)?;
    let machine = session.machine().ok_or("no home directory")?;
    Ok(ContextPreview { file: machine.display(&file), masked: ops::context_commands_line(&commands, true) })
}

#[tauri::command]
async fn add_context(session: State<'_, Session>, fields: [String; 5]) -> Res<String> {
    let form = ContextForm::with_values(fields);
    let name = form.name().to_string();
    if session.completer.lock().unwrap().contexts.contains(&name) {
        return Err(format!("context {name} already exists; pick another name"));
    }
    let machine = session.machine().ok_or("no home directory")?;
    fs::create_dir_all(machine.config_d()).map_err(|e| e.to_string())?;
    let file = context_file(&session, &name)?;
    let commands = form.commands(&file)?;
    save_context(&session, &name, &commands)
}

/// Runs the `kubectl config` writes; the journal only ever sees masked secrets.
fn save_context(session: &Session, name: &str, commands: &[Vec<String>]) -> Res<String> {
    let shown = helpers::shell(&ops::context_commands_line(commands, true));
    let journal = session.journal.lock().unwrap().record(&shown, &format!("Contexts ▸ add {name}"), RunMode::Capture, false);
    let result = helpers::run_capture(&helpers::shell(&ops::context_commands_line(commands, false)));
    session.finish(journal, &result);
    result.map(|_| format!("Context {name} added"))
}

/// Imports a context from a k3s server: ssh + sudo cat in a terminal (you type the
/// passwords there), then the client certificate and key become a new context.
#[tauri::command]
fn import_k3s(app: AppHandle, session: State<Session>, procs: State<Procs>, fields: [String; 3], cols: u16, rows: u16) -> Res<u64> {
    let form = K3sForm::with_values(fields.clone());
    let name = form.name().to_string();
    if session.completer.lock().unwrap().contexts.contains(&name) {
        return Err(format!("context {name} already exists; pick another name"));
    }
    let fetch = form.fetch()?;
    let file = context_file(&session, &name)?;
    let machine = session.machine().ok_or("no home directory")?;
    // The k3s.yaml is read from a copy `tee` writes, not from the terminal: on Windows the
    // terminal is ConPTY, which redraws output at the window width, so the long certificate and
    // key lines came back broken. The copy is private (umask 077) and deleted right after.
    let copy = machine.home.join(".kube").join(format!(".kubewatcher-k3s-{name}.tmp"));
    let copy_target = runner::target_path(&copy);
    let argv = helpers::shell(&format!(
        "mkdir -p {dir} && umask 077 && {ssh} | tee {copy}",
        dir = helpers::shell_join(&[runner::target_path(&machine.home.join(".kube"))]),
        ssh = helpers::shell_join(&fetch),
        copy = helpers::shell_join(std::slice::from_ref(&copy_target)),
    ));
    let journal = session.journal.lock().unwrap().record(&argv, &format!("Contexts ▸ import {name} from k3s"), RunMode::Interactive, false);
    let app2 = app.clone();
    procs.terminal(
        &app,
        &argv,
        cols,
        rows,
        Some("apiVersion:".into()),
        Box::new(move |outcome| {
            let session = app2.state::<Session>();
            let text = fs::read_to_string(&copy).map_err(|e| format!("can't read the copy of k3s.yaml {copy_target}: {e}"));
            let _ = fs::remove_file(&copy);
            diag::write(&format!(
                "info  [k3s import] terminal ended: {}; copy {copy_target}: {}",
                outcome.as_ref().err().map_or("ok", |e| e.as_str()),
                text.as_ref().map_or_else(|e| e.clone(), |t| format!("{} bytes, {} line(s) (contents not logged), deleted", t.len(), t.lines().count()))
            ));
            let done = outcome.and(text).and_then(|text| {
                session.journal.lock().unwrap().finish(journal, true, "k3s.yaml read (contents not logged)");
                if let Some(machine) = session.machine() {
                    let _ = fs::create_dir_all(machine.config_d());
                }
                let form = K3sForm::with_values(fields);
                let commands = form.commands(&file, &text)?;
                save_context(&session, &name, &commands)
            });
            if let Err(e) = &done {
                session.journal.lock().unwrap().finish(journal, false, e);
            }
            let _ = app2.emit("k3s-imported", done);
        }),
    )
}

/// Gives every context in a shared file a file of its own (backups first).
#[tauri::command]
async fn split_contexts(session: State<'_, Session>) -> Res<String> {
    let machine = session.machine().ok_or("no home directory")?;
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S").to_string();
    let files: Vec<KubeconfigFile> = {
        let kubeconfigs = session.kubeconfigs.lock().unwrap();
        kubeconfigs.files_to_split(&machine).into_iter().cloned().collect()
    };
    if files.is_empty() {
        return Ok("Every context already has a file of its own".into());
    }
    let origin = "Contexts ▸ one file per context";
    let mut written = 0;
    fs::create_dir_all(machine.config_d()).map_err(|e| e.to_string())?;
    for file in files {
        let source = &file.path;
        let backup = std::path::PathBuf::from(format!("{}.bak-{stamp}", source.display()));
        let copied = fs::read_to_string(source).and_then(|text| helpers::write_private(&backup, &text));
        let outcome = copied.map(|()| "backup written".to_string()).map_err(|e| e.to_string());
        session.step(argv(&["cp", &runner::target_path(source), &runner::target_path(&backup)]), origin, outcome)?;
        for context in &file.contexts {
            let view = argv(&["kubectl", "config", "view", &format!("--kubeconfig={}", runner::target_path(source)), &format!("--context={context}"), "--minify", "--flatten", "--raw"]);
            let target = helpers::context_file_path(&machine.config_d(), context);
            let id = session.journal.lock().unwrap().record(&view, origin, RunMode::Capture, false);
            let result = helpers::run_capture(&view).and_then(|text| {
                let text: String = text.lines().filter(|l| !l.starts_with("current-context:")).map(|l| format!("{l}\n")).collect();
                helpers::write_private(&target, &text).map_err(|e| e.to_string())
            });
            let summary = result.as_ref().map(|()| format!("written to {} (0600, contents not logged)", machine.display(&target))).map_err(|e| e.clone());
            session.finish(id, &summary);
            result?;
            written += 1;
        }
        if *source == machine.kube_config() {
            let current = serde_json::to_string(&file.current).unwrap_or_default();
            let text = format!("apiVersion: v1\nkind: Config\nclusters: []\ncontexts: []\nusers: []\ncurrent-context: {current}\npreferences: {{}}\n");
            let outcome = helpers::write_private(source, &text).map(|()| "kept only current-context".to_string()).map_err(|e| e.to_string());
            session.step(helpers::shell(&format!("# kubewatcher: keep only current-context in {}", runner::target_path(source))), origin, outcome)?;
        } else {
            let outcome = fs::remove_file(source).map(|()| "deleted".to_string()).map_err(|e| e.to_string());
            session.step(argv(&["rm", &runner::target_path(source)]), origin, outcome)?;
        }
    }
    Ok(format!("{written} context(s) now in a file of their own; backups end in .bak-{stamp}"))
}

// ── experiments ────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExperimentInfo {
    label: String,
    changes: Vec<String>,
    resume_effect: &'static str,
    resume: PlanDto,
}

#[tauri::command]
fn experiment(session: State<Session>) -> Option<ExperimentInfo> {
    let experiment = session.experiment.lock().unwrap();
    let experiment = experiment.as_ref()?;
    let changes = session.journal.lock().unwrap().changes_since(experiment.journal_mark);
    let resume = Plan {
        title: format!("resume {}", experiment.label()),
        argv: experiment.resume_command(),
        run: RunAs::Change,
        confirm: Some(format!("Resume {}? Flux takes charge of it again", experiment.label())),
        origin: format!("Flux ▸ finish experiment on {}", experiment.label()),
    };
    Some(ExperimentInfo { label: experiment.label(), changes, resume_effect: experiment.resume_effect(), resume: resume.into() })
}

#[tauri::command]
fn plan_experiment(object: FluxRef) -> Res<PlanDto> {
    let selection = object.selection()?;
    let experiment = Experiment::new(selection.kind, selection.name, selection.namespace);
    let question = format!("Start an experiment on {}? Flux stops managing it until you finish", experiment.label());
    Ok(Plan { title: question.clone(), argv: experiment.suspend_command(), run: RunAs::Change, confirm: Some(question), origin: format!("Flux ▸ start experiment on {}", experiment.label()) }.into())
}

/// Suspends the object and starts tracking what changes meanwhile.
#[tauri::command]
async fn start_experiment(session: State<'_, Session>, object: FluxRef) -> Res<String> {
    let selection = object.selection()?;
    let mut experiment = Experiment::new(selection.kind, selection.name, selection.namespace);
    let argv = experiment.suspend_command();
    session.read(&argv, &format!("Flux ▸ start experiment on {}", experiment.label()), false)?;
    experiment.journal_mark = session.journal.lock().unwrap().last_id();
    let label = experiment.label();
    *session.experiment.lock().unwrap() = Some(experiment);
    Ok(format!("{label} is suspended. Change things and watch them stay; finish the experiment in GitOps"))
}

/// Resumes the object (`resume`) or leaves it suspended and stops tracking.
#[tauri::command]
async fn finish_experiment(session: State<'_, Session>, resume: bool) -> Res<String> {
    let Some(experiment) = session.experiment.lock().unwrap().clone() else { return Err("no experiment is running".into()) };
    let label = experiment.label();
    if resume {
        session.read(&experiment.resume_command(), &format!("Flux ▸ finish experiment on {label}"), false)?;
        *session.experiment.lock().unwrap() = None;
        Ok(format!("{label} resumed: Flux is in charge of it again"))
    } else {
        *session.experiment.lock().unwrap() = None;
        Ok(format!("{label} stays suspended; the status keeps showing it until someone resumes it"))
    }
}

// ── create a Flux object ───────────────────────────────────────────────────

#[derive(Serialize)]
struct Template {
    title: &'static str,
    fields: Vec<TemplateField>,
}

#[derive(Serialize)]
struct TemplateField {
    label: &'static str,
    default: &'static str,
    hint: &'static str,
    required: bool,
}

#[tauri::command]
fn flux_templates() -> Vec<Template> {
    templates()
        .into_iter()
        .map(|(title, fields)| Template { title, fields: fields.into_iter().map(|f| TemplateField { label: f.label, default: f.default, hint: f.hint, required: f.required }).collect() })
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FluxCreate {
    command: String,
    error: Option<String>,
    save_path: Option<String>,
}

/// The `flux create … --export` command the form builds, or what is still wrong.
#[tauri::command]
fn flux_create_command(template: usize, values: Vec<String>) -> Res<FluxCreate> {
    let form = FluxForm::with_values(template, values)?;
    let save_path = form.save_path().map(String::from);
    Ok(match form.command() {
        Ok(argv) => {
            let mut command = helpers::shell_join(&argv);
            if let Some(path) = &save_path {
                command = format!("{command} > {}", helpers::shell_join(std::slice::from_ref(path)));
            }
            FluxCreate { command, error: None, save_path }
        }
        Err(e) => FluxCreate { command: String::new(), error: Some(e), save_path },
    })
}

/// Runs the export: only prints YAML, nothing reaches the cluster.
#[tauri::command]
async fn flux_create_preview(session: State<'_, Session>, template: usize, values: Vec<String>) -> Res<String> {
    let form = FluxForm::with_values(template, values)?;
    let argv = form.command()?;
    session.read(&argv, &format!("Flux ▸ YAML for this {}", form.title()), false)
}

/// The confirm plan for writing the YAML to a new file (never over an existing one).
#[tauri::command]
fn plan_flux_create_write(session: State<Session>, template: usize, values: Vec<String>) -> Res<PlanDto> {
    let form = FluxForm::with_values(template, values)?;
    let argv = form.command()?;
    let path = form.save_path().ok_or("enter where to save it")?;
    let on_disk = match (path.strip_prefix("~/"), session.machine()) {
        (Some(rest), Some(machine)) => rest.split('/').fold(machine.home.clone(), |dir, part| dir.join(part)),
        _ => runner::host_path(path),
    };
    if on_disk.exists() {
        return Err(format!("{path} already exists; choose another name or delete it first"));
    }
    let line = format!("{} > {}", helpers::shell_join(&argv), helpers::shell_join(&[path.to_string()]));
    let question = format!("Write this {} to {path}?", form.title());
    Ok(Plan { title: question.clone(), argv: helpers::shell(&line), run: RunAs::Change, confirm: Some(question), origin: format!("Flux ▸ write a {}", form.title()) }.into())
}

// ── journal, cheatsheet, console ───────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct JournalEntry {
    id: u64,
    at: String,
    command: String,
    origin: String,
    kind: &'static str,
    change: bool,
    auto: bool,
    repeats: u32,
    ok: Option<bool>,
    seconds: Option<f64>,
    summary: String,
}

impl From<EntryView> for JournalEntry {
    fn from(e: EntryView) -> Self {
        Self { id: e.id, at: e.at, command: e.command, origin: e.origin, kind: e.kind, change: e.change, auto: e.auto, repeats: e.repeats, ok: e.ok, seconds: e.seconds, summary: e.summary }
    }
}

#[derive(Serialize)]
struct JournalView {
    entries: Vec<JournalEntry>,
    file: Option<String>,
}

#[tauri::command]
fn journal(session: State<Session>) -> JournalView {
    let entries = session.journal.lock().unwrap().entries().into_iter().map(Into::into).collect();
    let file = session.config_dir.lock().unwrap().as_ref().and(session.machine()).map(|m| {
        let state = runner::target_path(&m.home);
        format!("{state}/.local/state/kubewatcher/journal/")
    });
    JournalView { entries, file }
}

#[derive(Serialize)]
struct Cheat {
    section: &'static str,
    command: &'static str,
    description: &'static str,
}

#[tauri::command]
fn cheatsheet() -> Vec<Cheat> {
    all_entries().into_iter().map(|e| Cheat { section: e.section, command: e.command, description: e.description }).collect()
}

#[derive(Serialize)]
struct Completion {
    expanded: String,
    suggestions: Vec<String>,
}

/// What a console line expands to and what Tab could complete it with.
#[tauri::command]
fn complete(session: State<Session>, line: String) -> Completion {
    let expanded = helpers::expand_alias(line.trim_start_matches('!'));
    let (suggestions, _) = session.completer.lock().unwrap().suggestions(&line);
    Completion { expanded, suggestions }
}

/// Completes the console line in place, like Tab.
#[tauri::command]
fn tab_complete(session: State<Session>, line: String, backwards: bool) -> String {
    let mut line = line;
    session.completer.lock().unwrap().tab(&mut line, backwards);
    line
}

/// Loads the resource names Tab completes with.
#[tauri::command]
async fn load_completions(session: State<'_, Session>, namespace: Option<String>) -> Res<()> {
    let mut argv = argv(&["kubectl", "get", COMPLETION_KINDS, "-o", "name"]);
    argv.extend(ops::scope_args(namespace.as_deref()));
    let text = session.read(&argv, "load names for Tab completion", true)?;
    session.completer.lock().unwrap().set_resources(&text);
    Ok(())
}

#[tauri::command]
fn reset_completion(session: State<Session>) {
    session.completer.lock().unwrap().reset();
}

#[derive(Serialize)]
struct TimeWindow {
    /// Milliseconds since the epoch; None is open.
    from: Option<i64>,
    to: Option<i64>,
    label: String,
}

/// Reads a log time window (`15m`, `14:05`, `14:05-14:30`, …); None for empty input.
#[tauri::command]
fn time_window(input: String) -> Res<Option<TimeWindow>> {
    let filter = kubewatcher_core::data_structures::TimeFilter::parse(&input, chrono::Local::now())?;
    Ok(filter.map(|f| TimeWindow { from: f.from.map(|t| t.timestamp_millis()), to: f.to.map(|t| t.timestamp_millis()), label: f.label }))
}

// ── editing in general ─────────────────────────────────────────────────────

/// The form's fields (replicas, images, env, pull policy, cpu and memory) of a workload.
#[tauri::command]
async fn workload_spec(session: State<'_, Session>, kind: String, name: String, namespace: Option<String>) -> Res<edit::WorkloadSpec> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    if !edit::has_form(kind) {
        return Err(format!("{} has no form: edit its YAML", kind.name));
    }
    let json = session.read(&edit::read_spec(kind, &name, namespace.as_deref()), &format!("Resources ▸ edit {}/{name}", kind.name), false)?;
    edit::parse_spec(kind, &json)
}

/// One patch with every change of the form; the question lists them.
#[tauri::command]
fn plan_workload_patch(kind: String, name: String, namespace: Option<String>, before: edit::WorkloadSpec, after: edit::WorkloadSpec) -> Res<PlanDto> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    edit::patch_plan(kind, &name, namespace.as_deref(), &before, &after).map(Into::into)
}

/// The YAML to edit, without what the cluster fills in itself (status, managedFields),
/// which `kubectl replace` would only trip over.
#[tauri::command]
async fn edit_yaml(session: State<'_, Session>, kind: String, name: String, namespace: Option<String>) -> Res<String> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    let text = session.read(&edit::read_yaml(kind, &name, namespace.as_deref()), &format!("Resources ▸ edit {}/{name}", kind.name), false)?;
    Ok(edit::strip_server_fields(&text))
}

/// Writes the edited YAML next to the journal and plans `kubectl replace -f` with a diff.
#[tauri::command]
fn plan_replace_yaml(session: State<Session>, kind: String, name: String, original: String, edited: String) -> Res<PlanDto> {
    let kind = ops::kind(&kind).ok_or("unknown kind")?;
    let dir = session.config_dir.lock().unwrap().clone().ok_or("not connected yet")?.join("edits");
    fs::create_dir_all(&dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    let file = dir.join(format!("{}-{name}.yaml", kind.name));
    helpers::write_private(&file, &edited).map_err(|e| format!("can't write {}: {e}", file.display()))?;
    edit::replace_plan(kind, &name, &runner::target_path(&file), &original, &edited).map(Into::into)
}

#[derive(Serialize)]
struct DiagnosticLog {
    entries: Vec<String>,
    file: Option<String>,
}

/// The diagnostic log: every process started, exactly as the OS got it, and how it ended.
#[tauri::command]
fn diagnostic_log() -> DiagnosticLog {
    let (entries, file) = diag::snapshot();
    DiagnosticLog { entries, file: file.map(|f| f.display().to_string()) }
}

/// Opens the diagnostic log file in the system's text editor.
#[tauri::command]
fn open_diagnostic_log(app: AppHandle) -> Res<()> {
    use tauri_plugin_opener::OpenerExt;
    let (_, file) = diag::snapshot();
    let file = file.ok_or("there is no log file (see the first entry for why)")?;
    app.opener().open_path(file.display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Starts the WSL installation in its own console window (it asks for administrator
/// rights and usually a restart). Windows only.
#[tauri::command]
fn install_wsl() -> Res<()> {
    if !cfg!(windows) {
        return Err("WSL is only needed on Windows".into());
    }
    std::process::Command::new("cmd").args(["/c", "start", "Install WSL", "wsl.exe", "--install"]).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(Session::default())
        .manage(Procs::default())
        .setup(|app| {
            if let Ok(dir) = app.path().app_log_dir() {
                diag::open(&dir);
            }
            let var = |name: &str| std::env::var(name).unwrap_or_else(|_| "(not set)".to_string());
            diag::write(&format!(
                "info  kubewatcher desktop {} on {} {}
  this process's KUBECONFIG={}
  WSLENV={}
  working dir: {}",
                app.package_info().version,
                std::env::consts::OS,
                std::env::consts::ARCH,
                var("KUBECONFIG"),
                var("WSLENV"),
                std::env::current_dir().map(|d| d.display().to_string()).unwrap_or_default()
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            start,
            set_distro,
            tooling,
            plan_install,
            write_shell_wiring,
            list_contexts,
            list_namespaces,
            kinds,
            list_resources,
            list_helm,
            flux_kinds,
            list_flux,
            flux_health,
            flux_chain,
            plan_resource,
            plan_helm,
            plan_flux,
            plan_flux_kind,
            plan_context,
            plan_typed,
            run_once,
            run_stream,
            stop_stream,
            start_forward,
            forwards,
            stop_forward,
            run_terminal,
            terminal_write,
            terminal_resize,
            terminal_close,
            env_list,
            plan_pull_policy,
            workload_pods,
            plan_shell,
            preview_context,
            add_context,
            import_k3s,
            split_contexts,
            experiment,
            plan_experiment,
            start_experiment,
            finish_experiment,
            flux_templates,
            flux_create_command,
            flux_create_preview,
            plan_flux_create_write,
            journal,
            cheatsheet,
            complete,
            tab_complete,
            load_completions,
            reset_completion,
            install_wsl,
            time_window,
            workload_spec,
            plan_workload_patch,
            edit_yaml,
            plan_replace_yaml,
            diagnostic_log,
            open_diagnostic_log,
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let procs = window.state::<Procs>();
                if window.label() == "main" {
                    // The detached views (logs, inspector) live off the main window.
                    procs.stop_all();
                    for (label, other) in window.app_handle().webview_windows() {
                        if label != "main" {
                            let _ = other.destroy();
                        }
                    }
                } else {
                    procs.stop_streams_of(window.label());
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running kubewatcher");
}
