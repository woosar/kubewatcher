import { emit } from "@tauri-apps/api/event"
import { useSyncExternalStore } from "react"
import { toast } from "sonner"

import {
  api,
  type Environment,
  type ExperimentInfo,
  type Forward,
  type Contexts,
  type Plan,
  type TimeWindow,
  cell,
} from "@/lib/invocations"
import { EVENTS, VIEW, type Target } from "@/lib/view"

/**
 * The app's shared state in one small store: where it runs, the namespace scope, the
 * status shown everywhere (Flux health, experiment, port-forwards), the console dock and
 * the confirm dialog. `runPlan` is the one way an action runs: every change asks first.
 */

export type Page =
  | "clusters"
  | "workloads"
  | "helm"
  | "gitops"
  | "setup"
  | "history"
  | "learn"
  | "settings"

export interface Output {
  title: string
  command: string
  lines: string[]
  plan: Plan
  /** Running stream, if any. */
  streamId: number | null
  running: boolean
  failed: boolean
  /** Re-run every n seconds (typed `watch`, or the watch toggle). */
  every: number | null
  /** Logs fetched with timestamps: time shown locally and filterable. */
  isLog: boolean
  time: TimeWindow | null
  /** The resource and action it shows, when it came from one (logs of a pod…). */
  source: Source | null
  /** Logs that switch to whatever is selected next. */
  follows: boolean
}

export interface Source {
  kind: string
  name: string
  namespace: string | null
  action: string
}

/** A value to ask for before an action runs (scale, image, env, port-forward). */
export interface Ask {
  target: Target
  action: string
  title: string
  label: string
  hint: string
  initial: string
  current?: string[]
}

export interface State {
  env: Environment | null
  locked: boolean
  page: Page
  namespace: string | null
  previousNamespace: string | null
  namespaces: string[]
  currentContext: string
  /** Every context's name, for the quick switch in the sidebar. */
  contexts: string[]
  health: { suspended: string[]; failing: string[] }
  experiment: ExperimentInfo | null
  forwards: Forward[]
  live: boolean
  output: Output | null
  terminal: { id: number; title: string; ended: boolean } | null
  dockTab: "output" | "terminal" | "commands"
  dockOpen: boolean
  consoleFocus: number
  consoleText: string
  confirm: { plan: Plan; resolve: (yes: "run" | "edit" | false) => void } | null
  paletteOpen: boolean
  /** Bumped after every change, so lists reload. */
  changed: number
  ask: Ask | null
  /** Pods of a workload to pick one for a shell. */
  pods: { target: Target; list: { name: string; status: string }[] } | null
  /** Views open in windows of their own. */
  detached: { logs: boolean; inspector: boolean }
}

let state: State = {
  env: null,
  locked: false,
  page: "clusters",
  namespace: "default",
  previousNamespace: null,
  namespaces: [],
  currentContext: "",
  contexts: [],
  health: { suspended: [], failing: [] },
  experiment: null,
  forwards: [],
  live: true,
  output: null,
  terminal: null,
  dockTab: "output",
  dockOpen: false,
  consoleFocus: 0,
  consoleText: "",
  confirm: null,
  paletteOpen: false,
  changed: 0,
  ask: null,
  pods: null,
  detached: { logs: false, inspector: false },
}

const listeners = new Set<() => void>()

export function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) }
  listeners.forEach((l) => l())
}

export function get(): State {
  return state
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => select(state)
  )
}

export function setOutputLines(update: (lines: string[]) => string[]) {
  set((s) =>
    s.output ? { output: { ...s.output, lines: update(s.output.lines) } } : {}
  )
}

/** Bounded, so `logs -f` can run for hours (the terminal UI keeps the same number). */
export const MAX_LINES = 20_000

/**
 * Output that arrived before the stream's id was known (a stream starts printing right
 * away), handed over once it is: lines, and the end message if it already ended.
 */
export const early = {
  lines: new Map<number, string[]>(),
  ended: new Map<number, { ok: boolean; message: string }>(),
}

// ── status everywhere ──────────────────────────────────────────────────────

export async function refreshStatus() {
  const [health, experiment, forwards] = await Promise.all([
    api.fluxHealth().catch(() => ({ suspended: [], failing: [] })),
    api.experiment().catch(() => null),
    api.forwards().catch(() => ({ running: [], ended: [] })),
  ])
  for (const [forward, message] of forwards.ended)
    toast.error(`Port-forward ${forward.label} ended: ${message}`)
  set({ health, experiment, forwards: forwards.running })
}

/** Takes over a fresh context list: names, the current one and (when it changed) its namespace. */
export function adoptContexts(data: Contexts) {
  set((s) => ({
    contexts: data.table.rows.map((r) => cell(data.table, r, "NAME")),
    currentContext: data.current,
    ...(s.currentContext !== data.current
      ? { namespace: data.namespace ?? "default" }
      : {}),
  }))
}

/** Switches to another context (`kubectl config use-context`) and reloads what depends on it. */
export async function switchContext(name: string): Promise<boolean> {
  try {
    const ok = await runPlan(await api.planContext(name, "use"))
    if (!ok) return false
    const data = await api.listContexts().catch(() => null)
    if (data) adoptContexts(data)
    else set({ currentContext: name })
    set({ namespaces: await api.listNamespaces().catch(() => []) })
    set({ changed: Date.now() })
    void api.loadCompletions(get().namespace).catch(() => {})
    void refreshStatus()
    return true
  } catch (e) {
    toast.error(String(e))
    return false
  }
}

export function setNamespace(namespace: string | null) {
  set((s) => ({
    namespace,
    previousNamespace: s.namespace ?? s.previousNamespace,
  }))
}

/** All namespaces ⇄ the one before. */
export function toggleAllNamespaces() {
  const s = get()
  if (s.namespace === null) set({ namespace: s.previousNamespace ?? "default" })
  else set({ previousNamespace: s.namespace, namespace: null })
}

// ── running plans ──────────────────────────────────────────────────────────

/** Asks with the exact command; resolves "run", "edit" (put it in the console) or false. */
export function confirm(plan: Plan): Promise<"run" | "edit" | false> {
  return new Promise((resolve) => set({ confirm: { plan, resolve } }))
}

export function editInConsole(command: string) {
  // The console lives in the main window.
  if (VIEW) return void emit(EVENTS.console, command)
  set((s) => ({
    consoleText: command,
    consoleFocus: s.consoleFocus + 1,
    dockOpen: true,
  }))
}

function changed() {
  set((s) => ({ changed: s.changed + 1 }))
  if (VIEW) void emit(EVENTS.changed)
  else void refreshStatus()
}

/** Terminal size the dock's xterm last reported. */
export const terminalSize = { cols: 120, rows: 30 }

/** Runs a plan the way it says: asks first for changes, then shows or streams its output. */
export interface RunOptions {
  every?: number | null
  source?: Source | null
}

export async function runPlan(
  plan: Plan,
  options: RunOptions = {}
): Promise<boolean> {
  if (plan.confirm) {
    const answer = await confirm(plan)
    if (answer === "edit") {
      editInConsole(plan.command)
      return false
    }
    if (!answer) {
      toast("Cancelled")
      return false
    }
  }
  // A detached view has no console: the main window shows output and terminals.
  if (VIEW && plan.run !== "change" && plan.run !== "background") {
    await emit(EVENTS.run, { plan: { ...plan, confirm: null }, options })
    return true
  }
  try {
    switch (plan.run) {
      case "change": {
        const result = await api.runOnce(plan)
        const first = result.output.split("\n").find((l) => l.trim()) ?? "done"
        if (result.ok) toast.success(first, { description: plan.command })
        else
          toast.error(result.output || "failed", { description: plan.command })
        changed()
        return result.ok
      }
      case "view":
        await showOnce(plan, options.every ?? null, options.source ?? null)
        return true
      case "stream":
      case "change-stream":
        await showStream(plan, options.source ?? null)
        return true
      case "terminal":
        await openTerminal(plan)
        return true
      case "background": {
        const forward = await api.startForward(plan)
        toast.success(`Port-forward started: ${forward.label}`)
        void refreshStatus()
        return true
      }
    }
  } catch (e) {
    toast.error(String(e))
    return false
  }
}

function isLogCommand(plan: Plan) {
  return (
    plan.argv.includes("--timestamps") ||
    (plan.argv[0] === "flux" && plan.argv[1] === "logs")
  )
}

async function stopCurrentOutput() {
  const current = get().output
  if (current?.streamId != null) await api.stopStream(current.streamId)
}

const isLogAction = (source: Source | null) =>
  source?.action === "logs" || source?.action === "previous-logs"

export async function showOnce(
  plan: Plan,
  every: number | null,
  source: Source | null = null
) {
  await stopCurrentOutput()
  set({
    dockOpen: true,
    dockTab: "output",
    output: {
      title: plan.title,
      command: plan.command,
      lines: [],
      plan,
      streamId: null,
      running: true,
      failed: false,
      every,
      isLog: isLogCommand(plan),
      time: null,
      source,
      follows: isLogAction(source),
    },
  })
  await rerunOutput()
}

export async function rerunOutput(auto = false) {
  const output = get().output
  if (!output || output.streamId != null) return
  set((s) => (s.output ? { output: { ...s.output, running: true } } : {}))
  const result = await api.runOnce(output.plan, auto)
  set((s) =>
    s.output && s.output.plan === output.plan
      ? {
          output: {
            ...s.output,
            running: false,
            failed: !result.ok,
            lines: (result.output || "(no output)").split("\n"),
          },
        }
      : {}
  )
}

export async function showStream(plan: Plan, source: Source | null = null) {
  await stopCurrentOutput()
  set({
    dockOpen: true,
    dockTab: "output",
    output: {
      title: plan.title,
      command: plan.command,
      lines: [],
      plan,
      streamId: null,
      running: true,
      failed: false,
      every: null,
      isLog: isLogCommand(plan),
      time: get().output?.follows ? get().output!.time : null,
      source,
      follows: isLogAction(source),
    },
  })
  const id = await api.runStream(plan)
  const lines = early.lines.get(id) ?? []
  const ended = early.ended.get(id)
  early.lines.delete(id)
  early.ended.delete(id)
  set((s) =>
    s.output && s.output.plan === plan
      ? {
          output: {
            ...s.output,
            lines: ended ? [...lines, `── ${ended.message} ──`] : lines,
            streamId: ended ? null : id,
            running: !ended,
          },
        }
      : {}
  )
  if (plan.run === "change-stream") changed()
}

export async function stopOutput() {
  await stopCurrentOutput()
  set((s) =>
    s.output ? { output: { ...s.output, running: false, streamId: null } } : {}
  )
}

export async function openTerminal(plan: Plan) {
  const current = get().terminal
  if (current && !current.ended) await api.terminalClose(current.id)
  set({ terminal: null, dockOpen: true, dockTab: "terminal" })
  const id = await api.runTerminal(plan, terminalSize.cols, terminalSize.rows)
  set({ terminal: { id, title: plan.title, ended: false } })
}

/** Runs a line typed into the console, the way its shape says. */
export async function runTyped(line: string) {
  if (!line.trim()) return
  try {
    const plan = await api.planTyped(line)
    const watch = plan.title.match(/ ·([\d.]+)s$/)
    if (watch) {
      plan.title = plan.title.replace(/ ·[\d.]+s$/, "")
      await runPlan(plan, { every: Number(watch[1]) })
    } else {
      await runPlan(plan)
    }
    set((s) => ({ changed: s.changed + 1 }))
  } catch (e) {
    toast.error(String(e))
  }
}
