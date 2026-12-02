import { emit, listen } from "@tauri-apps/api/event"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { OutputView, useOutputFeed } from "@/components/kw/console-dock"
import { ConfirmDialog } from "@/components/kw/dialogs"
import { Inspector } from "@/components/kw/inspector"
import { WorkloadDialogs } from "@/components/kw/workload-dialogs"
import { Button } from "@/components/ui/button"
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { isTyping } from "@/lib/keys"
import { get, showStream, stopOutput } from "@/lib/store"
import { EVENTS, targetKey, type DetachedView, type Target } from "@/lib/view"
import { inspectorKeys, kindLabel, planFor } from "@/lib/workload-actions"

/** The selection of the main window's Workloads page, as it changes. */
function useTarget(): Target | null {
  const [target, setTarget] = useState<Target | null>(null)
  useEffect(() => {
    const off = listen<Target | null>(EVENTS.target, (e) =>
      setTarget(e.payload)
    )
    void off.then(() => emit(EVENTS.hello))
    return () => void off.then((f) => f())
  }, [])
  return target
}

/** Logs of the selected pod or workload; switches when the selection does. */
function LogsWindow({ target }: { target: Target | null }) {
  const [previous, setPrevious] = useState(false)
  const [pinned, setPinned] = useState(false)
  // The resource shown: the selection when it has logs, else the last one that had.
  const [shown, setShown] = useState<Target | null>(null)
  useOutputFeed()

  useEffect(() => {
    const off = listen<string>(EVENTS.logsMode, (e) =>
      setPrevious(e.payload === "previous")
    )
    return () => void off.then((f) => f())
  }, [])

  const candidate = target?.kind.logs && !pinned ? target : null
  const nextKey = targetKey(candidate)
  if (candidate && nextKey !== targetKey(shown)) setShown(candidate)

  const showKey = targetKey(shown)
  const wantsPrevious = previous && shown?.kind.name === "pods"
  useEffect(() => {
    if (!shown) return
    const action = wantsPrevious ? "previous-logs" : "logs"
    planFor(shown, action)
      .then((plan) =>
        showStream(plan, {
          kind: shown.kind.name,
          name: shown.name,
          namespace: shown.namespace,
          action,
        })
      )
      .catch((e) => toast.error(String(e)))
    // Re-run only when the resource or the mode changes, not on every row refresh.
  }, [showKey, wantsPrevious]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const stop = () => void stopOutput()
    window.addEventListener("beforeunload", stop)
    return () => window.removeEventListener("beforeunload", stop)
  }, [])

  const elsewhere = target && !target.kind.logs
  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="min-w-0 flex-1 truncate font-heading text-sm font-semibold">
          {shown
            ? `Logs · ${kindLabel(shown.kind.name).replace(/s$/, "")} ${shown.name}`
            : "Logs"}
          {shown?.namespace && (
            <span className="font-normal text-muted-foreground">
              {" "}
              · {shown.namespace}
            </span>
          )}
        </span>
        {elsewhere && (
          <span className="text-xs text-muted-foreground">
            {kindLabel(target.kind.name)} have no logs
          </span>
        )}
        {shown?.kind.name === "pods" && (
          <Button
            size="xs"
            variant={previous ? "secondary" : "outline"}
            onClick={() => setPrevious(!previous)}
            title="The logs of the container before its last restart"
          >
            Previous
          </Button>
        )}
        <Button
          size="xs"
          variant={pinned ? "secondary" : "outline"}
          onClick={() => setPinned(!pinned)}
          title="Keep showing this one when the selection changes"
        >
          {pinned ? "Pinned" : "Pin"}
        </Button>
      </header>
      <OutputView empty="Select a pod or workload in the main window: its logs show here." />
    </div>
  )
}

function InspectorWindow({ target }: { target: Target | null }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!target || get().confirm || isTyping(e.target)) return
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (document.querySelector("[role=dialog]")) return
      const f = inspectorKeys(target)[e.key]
      if (!f) return
      e.preventDefault()
      f()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [target])

  if (!target)
    return (
      <div className="p-6 text-sm text-muted-foreground">
        Select something on the Workloads page of the main window: it shows
        here.
      </div>
    )
  return (
    <div className="flex h-full flex-col bg-sidebar/70">
      <Inspector target={target} />
    </div>
  )
}

/** A view the main window detached: follows its selection, runs output through it. */
export function DetachedApp({ view }: { view: DetachedView }) {
  const target = useTarget()
  return (
    <TooltipProvider>
      <div className="h-full overflow-hidden">
        {view === "logs" ? (
          <LogsWindow target={target} />
        ) : (
          <InspectorWindow target={target} />
        )}
      </div>
      <ConfirmDialog />
      <WorkloadDialogs />
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}
