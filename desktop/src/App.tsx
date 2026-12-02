import { emit, listen } from "@tauri-apps/api/event"
import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { useEffect } from "react"
import { toast } from "sonner"

import { CommandPalette, LEADER } from "@/components/kw/command-palette"
import { ConsoleDock } from "@/components/kw/console-dock"
import { ConfirmDialog } from "@/components/kw/dialogs"
import { Sidebar } from "@/components/kw/shell"
import { WorkloadDialogs } from "@/components/kw/workload-dialogs"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { api, type Plan } from "@/lib/invocations"
import { focusFilter, handlePageKey, isTyping } from "@/lib/keys"
import {
  editInConsole,
  get,
  refreshStatus,
  runPlan,
  set,
  stopOutput,
  useStore,
  type Page,
  type RunOptions,
} from "@/lib/store"
import { EVENTS, published } from "@/lib/view"
import { openDetached } from "@/lib/workload-actions"
import { ClustersPage } from "@/pages/clusters"
import { GitOpsPage } from "@/pages/gitops"
import { HelmPage } from "@/pages/helm"
import {
  HistoryPage,
  LearnPage,
  SettingsPage,
} from "@/pages/history-learn-settings"
import { SetupPage } from "@/pages/setup"
import { WorkloadsPage } from "@/pages/workloads"

const PAGES_BY_KEY: Record<string, Page> = {
  "1": "clusters",
  "2": "workloads",
  "3": "helm",
  "4": "gitops",
  "5": "setup",
  "6": "history",
  "7": "learn",
  ",": "settings",
}

/** Views still open in their own windows (after a reload of the main window). */
async function adoptDetachedViews() {
  for (const view of ["logs", "inspector"] as const) {
    const window = await WebviewWindow.getByLabel(view).catch(() => null)
    if (!window) continue
    set((s) => ({ detached: { ...s.detached, [view]: true } }))
    void window.once("tauri://destroyed", () =>
      set((s) => ({ detached: { ...s.detached, [view]: false } }))
    )
  }
}

/** Connects to where the tools run, checks them, and loads what every page needs. */
async function boot() {
  void adoptDetachedViews()
  const env = await api.start()
  set({ env })
  if (env.problem) {
    set({ locked: true, page: "setup" })
    return
  }
  const tools = await api.tooling(false).catch(() => [])
  const missing = tools.some((t) => t.state === "missing")
  set({ locked: missing, page: missing ? "setup" : get().page })
  if (missing) return
  const contexts = await api.listContexts().catch(() => null)
  if (contexts)
    set({
      currentContext: contexts.current,
      namespace: contexts.namespace ?? "default",
    })
  const namespaces = await api.listNamespaces().catch(() => [])
  set({ namespaces })
  void api.loadCompletions(get().namespace).catch(() => {})
  void refreshStatus()
}

let leader = false

/** Moves the console's logs into their own window, which follows the selection. */
export function detachLogs() {
  void stopOutput()
  set((s) => ({
    output: null,
    detached: { ...s.detached, logs: true },
  }))
  void openDetached("logs", () =>
    set((s) => ({ detached: { ...s.detached, logs: false } }))
  )
}

/** Answers the detached windows: run what they hand over, reload after their changes. */
function serveDetachedViews() {
  const offs = [
    listen<{ plan: Plan; options: RunOptions }>(EVENTS.run, (e) => {
      void runPlan(e.payload.plan, e.payload.options)
    }),
    listen<string>(EVENTS.console, (e) => editInConsole(e.payload)),
    listen(EVENTS.hello, () => void emit(EVENTS.target, published.target)),
    listen(EVENTS.changed, () => {
      set((s) => ({ changed: s.changed + 1 }))
      void refreshStatus()
    }),
  ]
  return () => offs.forEach((off) => void off.then((f) => f()))
}

function onKey(e: KeyboardEvent) {
  const s = get()
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault()
    set({ paletteOpen: !s.paletteOpen })
    return
  }
  if (
    s.confirm ||
    s.paletteOpen ||
    isTyping(e.target) ||
    e.ctrlKey ||
    e.metaKey ||
    e.altKey
  )
    return
  if (document.querySelector("[role=dialog]")) return
  if (leader) {
    leader = false
    const entry = LEADER.find(([key]) => key === e.key)
    if (entry) {
      e.preventDefault()
      entry[2]()
    }
    return
  }
  if (s.locked && !["5", ",", "?"].includes(e.key)) {
    if (/^[1-7]$/.test(e.key))
      toast.error("Tools are missing: install them in Setup first")
    return
  }
  const page = PAGES_BY_KEY[e.key]
  if (page) {
    e.preventDefault()
    set({ page })
    return
  }
  switch (e.key) {
    case " ":
      e.preventDefault()
      leader = true
      toast(
        "Space: p pods · d deployments · s services · h helm · F gitops · a all namespaces · …",
        { duration: 1500 }
      )
      return
    case ":":
      e.preventDefault()
      set((st) => ({ consoleFocus: st.consoleFocus + 1, dockOpen: true }))
      return
    case "/":
      if (focusFilter()) e.preventDefault()
      return
    case "w":
      set({ live: !s.live })
      toast(`Live refresh every 2 s ${s.live ? "off" : "on"}`)
      return
    case "J":
      set({ dockOpen: true, dockTab: "commands" })
      return
    case "Escape":
      if (s.dockOpen) set({ dockOpen: false })
      return
    case "F5":
    case "R":
      e.preventDefault()
      set((st) => ({ changed: st.changed + 1 }))
      return
  }
  if (handlePageKey(e)) e.preventDefault()
}

export default function App() {
  const page = useStore((s) => s.page)
  const experiment = useStore((s) => s.experiment)

  useEffect(() => {
    void boot().catch((e) => toast.error(String(e)))
    window.addEventListener("keydown", onKey)
    const status = setInterval(() => !get().locked && refreshStatus(), 10_000)
    const unserve = serveDetachedViews()
    return () => {
      window.removeEventListener("keydown", onKey)
      clearInterval(status)
      unserve()
    }
  }, [])

  // Leaving with an object suspended is how clusters quietly drift from git: warn once.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (experiment) e.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [experiment])

  return (
    <TooltipProvider>
      <div className="flex h-full overflow-hidden">
        <Sidebar />
        <div className="flex min-w-0 flex-1 flex-col">
          {page === "clusters" && <ClustersPage />}
          {page === "workloads" && <WorkloadsPage />}
          {page === "helm" && <HelmPage />}
          {page === "gitops" && <GitOpsPage />}
          {page === "setup" && <SetupPage />}
          {page === "history" && <HistoryPage />}
          {page === "learn" && <LearnPage />}
          {page === "settings" && <SettingsPage />}
          <ConsoleDock onDetachLogs={detachLogs} />
        </div>
      </div>
      <ConfirmDialog />
      <WorkloadDialogs />
      <CommandPalette />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}
