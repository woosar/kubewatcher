import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"

/**
 * One typed wrapper per Tauri command, and the only place `invoke` is called.
 * Each wrapper matches a `#[tauri::command]` in src-tauri/src/lib.rs. What a list or an
 * action runs is decided in Rust (kubewatcher-core's `ops`), never here.
 */

export interface Environment {
  mode: "wsl" | "linux" | "macos"
  distro: string
  distros: string[]
  home: string
  problem: string | null
}

export interface Table {
  headers: string[]
  rows: string[][]
}

export interface Listed {
  table: Table
  command: string
}

/** How a plan runs: see `RunAs` in kubewatcher-core. */
export type RunKind =
  "view" | "stream" | "change" | "change-stream" | "terminal" | "background"

export interface Plan {
  title: string
  argv: string[]
  command: string
  run: RunKind
  confirm: string | null
  origin: string
}

export interface KindInfo {
  name: string
  group: string
  namespaced: boolean
  logs: boolean
  exec: boolean
  restart: boolean
  scale: boolean
  forward: boolean
}

export interface FluxKindInfo {
  label: string
  kind: string
  card: string
  controller: string
  overview: boolean
  reconcile: boolean
  tree: boolean
}

export interface FluxRef {
  kind: string
  name: string
  namespace: string | null
  suspended: boolean
  ready: string
  message: string
  advice: [string, string] | null
}

export interface ToolRow {
  name: string
  installed: string
  latest: string
  location: string
  state: string
  needsInstall: boolean
  problem: string | null
}

export interface InstallPlan {
  title: string
  lines: string[]
  command: string[] | null
  shell: boolean
}

export interface Contexts {
  table: Table
  current: string
  namespace: string | null
  splitLines: string[]
}

export interface HelmList extends Listed {
  storage: (string | null)[]
  storageNamespaces: string[]
}

export interface JournalEntry {
  id: number
  at: string
  command: string
  origin: string
  kind: string
  change: boolean
  auto: boolean
  repeats: number
  ok: boolean | null
  seconds: number | null
  summary: string
}

export interface Forward {
  id: number
  label: string
  journal: number
}

export interface ChainLink {
  role: string
  kind: string
  name: string
  namespace: string
  label: string | null
}

export interface ExperimentInfo {
  label: string
  changes: string[]
  resumeEffect: string
  resume: Plan
}

export interface Template {
  title: string
  fields: { label: string; default: string; hint: string; required: boolean }[]
}

export interface TimeWindow {
  from: number | null
  to: number | null
  label: string
}

export interface EnvVar {
  name: string
  /** Literal value; null when it comes from a secret, config map or field. */
  value: string | null
  from: string | null
  raw: unknown
}

export interface Amounts {
  cpu: string
  memory: string
}

export interface ContainerSpec {
  name: string
  image: string
  pullPolicy: string
  env: EnvVar[]
  requests: Amounts
  limits: Amounts
  rawResources: unknown
}

/** The fields the edit form shows; replicas is null for kinds without them. */
export interface WorkloadSpec {
  replicas: number | null
  containers: ContainerSpec[]
}

const call = <T>(command: string, args?: Record<string, unknown>) =>
  invoke<T>(command, args)

export const api = {
  start: () => call<Environment>("start"),
  setDistro: (distro: string) => call<Environment>("set_distro", { distro }),
  installWsl: () => call<void>("install_wsl"),

  tooling: (latest: boolean) => call<ToolRow[]>("tooling", { latest }),
  planInstall: (names: string[]) =>
    call<InstallPlan>("plan_install", { names }),
  writeShellWiring: () => call<string>("write_shell_wiring"),

  listContexts: () => call<Contexts>("list_contexts"),
  listNamespaces: () => call<string[]>("list_namespaces"),
  kinds: () => call<KindInfo[]>("kinds"),
  listResources: (kind: string, namespace: string | null, auto: boolean) =>
    call<Listed>("list_resources", { kind, namespace, auto }),
  listHelm: (namespace: string | null, auto: boolean) =>
    call<HelmList>("list_helm", { namespace, auto }),
  fluxKinds: () => call<FluxKindInfo[]>("flux_kinds"),
  listFlux: (label: string, problemsOnly: boolean, auto: boolean) =>
    call<Listed & { refs: (FluxRef | null)[] }>("list_flux", {
      label,
      problemsOnly,
      auto,
    }),
  fluxHealth: () =>
    call<{ suspended: string[]; failing: string[] }>("flux_health"),
  fluxChain: (object: FluxRef) => call<ChainLink[]>("flux_chain", { object }),

  planResource: (
    kind: string,
    name: string,
    namespace: string | null,
    action: string,
    input = ""
  ) => call<Plan>("plan_resource", { kind, name, namespace, action, input }),
  planHelm: (
    release: string,
    namespace: string | null,
    managed: boolean,
    action: string,
    input = ""
  ) => call<Plan>("plan_helm", { release, namespace, managed, action, input }),
  planFlux: (object: FluxRef, action: string, input = "") =>
    call<Plan>("plan_flux", { object, action, input }),
  planFluxKind: (label: string, namespaces: string[], action: string) =>
    call<Plan>("plan_flux_kind", { label, namespaces, action }),
  planContext: (name: string, action: string) =>
    call<Plan>("plan_context", { name, action }),
  planTyped: (line: string) => call<Plan>("plan_typed", { line }),
  planShell: (pod: string, namespace: string | null) =>
    call<Plan>("plan_shell", { pod, namespace }),
  planPullPolicy: (kind: string, name: string, namespace: string | null) =>
    call<Plan>("plan_pull_policy", { kind, name, namespace }),

  runOnce: (plan: Plan, auto = false) =>
    call<{ ok: boolean; output: string }>("run_once", { plan, auto }),
  runStream: (plan: Plan) => call<number>("run_stream", { plan }),
  stopStream: (id: number) => call<void>("stop_stream", { id }),
  startForward: (plan: Plan) => call<Forward>("start_forward", { plan }),
  forwards: () =>
    call<{ running: Forward[]; ended: [Forward, string][] }>("forwards"),
  stopForward: (id: number) => call<string | null>("stop_forward", { id }),
  runTerminal: (plan: Plan, cols: number, rows: number) =>
    call<number>("run_terminal", { plan, cols, rows }),
  terminalWrite: (id: number, data: string) =>
    call<void>("terminal_write", { id, data }),
  terminalResize: (id: number, cols: number, rows: number) =>
    call<void>("terminal_resize", { id, cols, rows }),
  terminalClose: (id: number) => call<void>("terminal_close", { id }),

  envList: (kind: string, name: string, namespace: string | null) =>
    call<string[]>("env_list", { kind, name, namespace }),
  workloadPods: (kind: string, name: string, namespace: string | null) =>
    call<{ name: string; status: string }[]>("workload_pods", {
      kind,
      name,
      namespace,
    }),

  previewContext: (fields: string[]) =>
    call<{ file: string; masked: string }>("preview_context", { fields }),
  addContext: (fields: string[]) => call<string>("add_context", { fields }),
  importK3s: (fields: string[], cols: number, rows: number) =>
    call<number>("import_k3s", { fields, cols, rows }),
  splitContexts: () => call<string>("split_contexts"),

  experiment: () => call<ExperimentInfo | null>("experiment"),
  planExperiment: (object: FluxRef) =>
    call<Plan>("plan_experiment", { object }),
  startExperiment: (object: FluxRef) =>
    call<string>("start_experiment", { object }),
  finishExperiment: (resume: boolean) =>
    call<string>("finish_experiment", { resume }),

  fluxTemplates: () => call<Template[]>("flux_templates"),
  fluxCreateCommand: (template: number, values: string[]) =>
    call<{ command: string; error: string | null; savePath: string | null }>(
      "flux_create_command",
      { template, values }
    ),
  fluxCreatePreview: (template: number, values: string[]) =>
    call<string>("flux_create_preview", { template, values }),
  planFluxCreateWrite: (template: number, values: string[]) =>
    call<Plan>("plan_flux_create_write", { template, values }),

  journal: () =>
    call<{ entries: JournalEntry[]; file: string | null }>("journal"),
  diagnosticLog: () =>
    call<{ entries: string[]; file: string | null }>("diagnostic_log"),
  openDiagnosticLog: () => call<void>("open_diagnostic_log"),
  cheatsheet: () =>
    call<{ section: string; command: string; description: string }[]>(
      "cheatsheet"
    ),
  complete: (line: string) =>
    call<{ expanded: string; suggestions: string[] }>("complete", { line }),
  tabComplete: (line: string, backwards: boolean) =>
    call<string>("tab_complete", { line, backwards }),
  loadCompletions: (namespace: string | null) =>
    call<void>("load_completions", { namespace }),
  resetCompletion: () => call<void>("reset_completion"),
  timeWindow: (input: string) =>
    call<TimeWindow | null>("time_window", { input }),

  workloadSpec: (kind: string, name: string, namespace: string | null) =>
    call<WorkloadSpec>("workload_spec", { kind, name, namespace }),
  planWorkloadPatch: (
    kind: string,
    name: string,
    namespace: string | null,
    before: WorkloadSpec,
    after: WorkloadSpec
  ) =>
    call<Plan>("plan_workload_patch", { kind, name, namespace, before, after }),
  editYaml: (kind: string, name: string, namespace: string | null) =>
    call<string>("edit_yaml", { kind, name, namespace }),
  planReplaceYaml: (
    kind: string,
    name: string,
    original: string,
    edited: string
  ) => call<Plan>("plan_replace_yaml", { kind, name, original, edited }),
}

export const events = {
  streamLine: (
    handler: (e: { id: number; line: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ id: number; line: string }>("stream-line", (e) =>
      handler(e.payload)
    ),
  streamEnd: (
    handler: (e: { id: number; ok: boolean; message: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ id: number; ok: boolean; message: string }>("stream-end", (e) =>
      handler(e.payload)
    ),
  ptyData: (
    handler: (e: { id: number; data: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ id: number; data: string }>("pty-data", (e) => handler(e.payload)),
  ptyExit: (
    handler: (e: { id: number; ok: boolean; message: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ id: number; ok: boolean; message: string }>("pty-exit", (e) =>
      handler(e.payload)
    ),
  k3sImported: (
    handler: (result: { Ok?: string; Err?: string }) => void
  ): Promise<UnlistenFn> =>
    listen<{ Ok?: string; Err?: string }>("k3s-imported", (e) =>
      handler(e.payload)
    ),
}

/** A cell of a row by column name. */
export function cell(table: Table, row: string[], column: string): string {
  const index = table.headers.indexOf(column)
  return index >= 0 ? (row[index] ?? "") : ""
}
