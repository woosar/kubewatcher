import { emit } from "@tauri-apps/api/event"
import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { toast } from "sonner"

import { api } from "@/lib/invocations"
import { runPlan, set } from "@/lib/store"
import { EVENTS, type DetachedView, type Target } from "@/lib/view"

/**
 * What the Workloads inspector does, usable from any window: the main window's page and the
 * detached inspector run the same actions with the same questions.
 */

export const LABELS: Record<string, string> = {
  persistentvolumeclaims: "Volume claims",
  persistentvolumes: "Volumes",
  horizontalpodautoscalers: "Autoscalers",
  storageclasses: "Storage classes",
  serviceaccounts: "Service accounts",
  statefulsets: "StatefulSets",
  daemonsets: "DaemonSets",
  replicasets: "ReplicaSets",
  cronjobs: "CronJobs",
  configmaps: "ConfigMaps",
}
export const kindLabel = (name: string) =>
  LABELS[name] ?? name.charAt(0).toUpperCase() + name.slice(1)

export function targetCell(t: Target, column: string): string {
  const index = t.headers.indexOf(column)
  return index >= 0 ? (t.row[index] ?? "") : ""
}

export const planFor = (t: Target, action: string, input = "") =>
  api.planResource(t.kind.name, t.name, t.namespace, action, input)

export async function act(t: Target, action: string, input = "") {
  try {
    await runPlan(await planFor(t, action, input), {
      source: {
        kind: t.kind.name,
        name: t.name,
        namespace: t.namespace,
        action,
      },
    })
  } catch (e) {
    toast.error(String(e))
  }
}

/** Remembered `KEY=VALUE` changes per workload: fiddling means changing the same thing again. */
export const lastEnv = new Map<string, string>()

export async function askFor(t: Target, action: string) {
  const target = `${t.kind.name}/${t.name}`
  if (action === "scale") {
    const ready = targetCell(t, "READY").split("/")[1]
    set({
      ask: {
        target: t,
        action,
        title: `Scale ${target}`,
        label: "Replicas",
        hint: "How many pods should run",
        initial: ready || targetCell(t, "DESIRED") || "1",
      },
    })
  } else if (action === "port-forward") {
    const port = targetCell(t, "PORT(S)").split(/[/:,]/)[0]
    set({
      ask: {
        target: t,
        action,
        title: `Port-forward ${target}`,
        label: "Ports",
        hint: "LOCAL:REMOTE, e.g. 8080:80",
        initial: /^\d+$/.test(port) ? `${port}:${port}` : "",
      },
    })
  } else if (action === "image") {
    const containers = targetCell(t, "CONTAINERS").split(",")
    const images = targetCell(t, "IMAGES").split(",")
    set({
      ask: {
        target: t,
        action,
        title: `Set image of ${target}`,
        label: "Images",
        hint: "CONTAINER=IMAGE:TAG …",
        initial: containers.map((c, i) => `${c}=${images[i] ?? ""}`).join(" "),
      },
    })
  } else if (action === "env") {
    try {
      const current = await api.envList(t.kind.name, t.name, t.namespace)
      set({
        ask: {
          target: t,
          action,
          title: `Change env of ${target}`,
          label: "Change",
          hint: "KEY=VALUE sets, KEY- removes",
          initial: lastEnv.get(target) ?? "",
          current,
        },
      })
    } catch (e) {
      toast.error(String(e))
    }
  }
}

export async function shell(t: Target) {
  if (t.kind.name === "pods") return act(t, "shell")
  if (!t.kind.exec)
    return void toast.error(`exec is not available for ${t.kind.name}`)
  try {
    const list = await api.workloadPods(t.kind.name, t.name, t.namespace)
    if (list.length === 1)
      await runPlan(await api.planShell(list[0].name, t.namespace))
    else set({ pods: { target: t, list } })
  } catch (e) {
    toast.error(String(e))
  }
}

export async function pullPolicy(t: Target) {
  try {
    await runPlan(await api.planPullPolicy(t.kind.name, t.name, t.namespace))
  } catch (e) {
    toast.error(String(e))
  }
}

/** Logs: into the logs window when it is open (it follows the selection), else the console. */
export async function logs(t: Target, previous = false) {
  const window = await WebviewWindow.getByLabel("logs").catch(() => null)
  if (window) {
    await emit(EVENTS.logsMode, previous ? "previous" : "current")
    await window.unminimize().catch(() => {})
    await window.setFocus().catch(() => {})
    return
  }
  return act(t, previous ? "previous-logs" : "logs")
}

const SIZES: Record<
  DetachedView,
  { width: number; height: number; title: string }
> = {
  logs: { width: 1100, height: 720, title: "kubewatcher · logs" },
  inspector: { width: 640, height: 860, title: "kubewatcher · inspector" },
}

/** Opens a view in its own window (or brings it forward); `onClosed` runs when it closes. */
export async function openDetached(view: DetachedView, onClosed: () => void) {
  const existing = await WebviewWindow.getByLabel(view).catch(() => null)
  if (existing) {
    await existing.unminimize().catch(() => {})
    await existing.setFocus().catch(() => {})
    return
  }
  const { width, height, title } = SIZES[view]
  const window = new WebviewWindow(view, {
    url: `index.html?view=${view}`,
    title,
    width,
    height,
    minWidth: 420,
    minHeight: 320,
  })
  void window.once("tauri://error", (e) => {
    toast.error(`Can't open the ${view} window: ${String(e.payload)}`)
    onClosed()
  })
  void window.once("tauri://destroyed", onClosed)
}

/** The single-key actions of the inspector (also the Workloads page's keys). */
export function inspectorKeys(t: Target): Record<string, () => void> {
  const k = t.kind
  const kind = k.name
  return {
    Enter: () => act(t, "describe"),
    d: () => act(t, "describe"),
    y: () => act(t, "yaml"),
    v: () => act(t, "events"),
    l: () => void logs(t),
    L: () => void logs(t, true),
    e: () => void shell(t),
    E: () => act(t, "edit"),
    x: () => act(t, "delete"),
    Delete: () => act(t, "delete"),
    r: () => act(t, "restart"),
    o: () => act(t, "rollout-status"),
    t: () => act(t, "trace"),
    s: () =>
      k.scale
        ? void askFor(t, "scale")
        : toast.error(
            kind === "pods"
              ? "pods aren't scaled directly: scale the Deployment or StatefulSet that owns them"
              : `scale is not available for ${kind}`
          ),
    f: () =>
      k.forward
        ? void askFor(t, "port-forward")
        : toast.error(`port-forward is not available for ${kind}`),
    i: () =>
      k.restart
        ? void askFor(t, "image")
        : toast.error(`set image is not available for ${kind}`),
    N: () =>
      k.restart
        ? void askFor(t, "env")
        : toast.error(`set env is not available for ${kind}`),
    p: () =>
      k.restart
        ? void pullPolicy(t)
        : toast.error(`imagePullPolicy is not available for ${kind}`),
  }
}
