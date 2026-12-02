import type { KindInfo } from "@/lib/invocations"

/**
 * Which window this is. The main window owns the app; `logs` and `inspector` are views it
 * detached into windows of their own. They follow the resource selected in the main window
 * and hand anything that needs the console (streams, terminals) back to it.
 */
export type DetachedView = "logs" | "inspector"

const param = new URLSearchParams(window.location.search).get("view")
export const VIEW: DetachedView | null =
  param === "logs" || param === "inspector" ? param : null

/** The resource selected on the Workloads page, with its row as listed. */
export interface Target {
  kind: KindInfo
  name: string
  namespace: string | null
  headers: string[]
  row: string[]
}

/** The main window's last published selection, for views that open later. */
export const published = { target: null as Target | null }

/** Same resource (the row itself may have changed). */
export const targetKey = (t: Target | null) =>
  t ? `${t.kind.name}/${t.namespace ?? ""}/${t.name}` : ""

/** Events between the windows. */
export const EVENTS = {
  /** main → views: the selection (or null). */
  target: "kw:target",
  /** view → main: send me the selection. */
  hello: "kw:hello",
  /** view → main: run this plan in your console (already confirmed). */
  run: "kw:run",
  /** view → main: put this command in your console to edit. */
  console: "kw:console",
  /** view → main: something changed, reload the lists. */
  changed: "kw:changed",
  /** → logs window: show current or previous logs. */
  logsMode: "kw:logs-mode",
} as const
