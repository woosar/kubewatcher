import { ExternalLink, RotateCw } from "lucide-react"
import { useEffect, useState } from "react"

import { EditPanel } from "@/components/kw/edit-panel"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { api, type Plan } from "@/lib/invocations"
import { useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import { targetKey, type Target } from "@/lib/view"
import {
  act,
  askFor,
  kindLabel,
  logs,
  planFor,
  pullPolicy,
  shell,
} from "@/lib/workload-actions"

function ActionButton({
  name,
  keyHint,
  onClick,
  plan,
}: {
  name: string
  keyHint?: string
  onClick: () => void
  plan?: () => Promise<Plan>
}) {
  const [title, setTitle] = useState<string | undefined>()
  return (
    <Button
      size="sm"
      variant="outline"
      title={title}
      onMouseEnter={() =>
        plan &&
        !title &&
        plan()
          .then((p) => setTitle(`$ ${p.command}`))
          .catch(() => {})
      }
      onClick={onClick}
    >
      {name}
      {keyHint && <Kbd className="ml-0.5">{keyHint}</Kbd>}
    </Button>
  )
}

type Tab = "details" | "describe" | "yaml" | "events" | "edit"
const TABS: Tab[] = ["details", "describe", "yaml", "events", "edit"]

/**
 * What is known about the selected resource and what can be done with it. Shown beside the
 * Workloads table or in a window of its own; either way it follows the selection.
 */
export function Inspector({
  target,
  onDetach,
}: {
  target: Target
  onDetach?: () => void
}) {
  // Kept while the selection changes: the next resource opens on the same tab.
  const [tab, setTab] = useState<Tab>("details")
  const [inspect, setInspect] = useState<{
    key: string
    text: string
    ok: boolean
  } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const changed = useStore((s) => s.changed)
  const kind = target.kind
  const key = `${targetKey(target)}|${tab}|${refresh}|${changed}`

  const { name: kindName } = kind
  const { name, namespace } = target
  useEffect(() => {
    if (tab === "details" || tab === "edit") return
    let alive = true
    api
      .planResource(kindName, name, namespace, tab, "")
      .then((p) => api.runOnce(p))
      .then((r) => alive && setInspect({ key, text: r.output, ok: r.ok }))
      .catch((e) => alive && setInspect({ key, text: String(e), ok: false }))
    return () => {
      alive = false
    }
  }, [key, tab, kindName, name, namespace])
  const shown = inspect?.key === key ? inspect : null

  const plan = (action: string) => () => planFor(target, action)
  return (
    <>
      <div className="flex flex-col gap-3 border-b border-border px-5 pt-5 pb-3.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {kindLabel(kind.name).replace(/s$/, "")}
            {target.namespace ? ` · ${target.namespace}` : ""}
          </span>
          {onDetach && (
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={onDetach}
              title="Open in its own window (follows the selection)"
              aria-label="Open the inspector in its own window"
            >
              <ExternalLink />
            </Button>
          )}
        </div>
        <span className="truncate font-heading text-[1.35rem] font-bold">
          {target.name}
        </span>
        <div className="flex flex-wrap gap-2">
          {kind.logs && (
            <ActionButton
              name="Logs"
              keyHint="l"
              onClick={() => void logs(target)}
              plan={plan("logs")}
            />
          )}
          {kind.name === "pods" && (
            <ActionButton
              name="Previous logs"
              keyHint="L"
              onClick={() => void logs(target, true)}
              plan={plan("previous-logs")}
            />
          )}
          {kind.exec && (
            <ActionButton
              name="Shell"
              keyHint="e"
              onClick={() => void shell(target)}
            />
          )}
          {kind.forward && (
            <ActionButton
              name="Port-forward"
              keyHint="f"
              onClick={() => void askFor(target, "port-forward")}
            />
          )}
          {kind.scale && (
            <ActionButton
              name="Scale"
              keyHint="s"
              onClick={() => void askFor(target, "scale")}
            />
          )}
          {kind.restart && (
            <ActionButton
              name="Restart"
              keyHint="r"
              onClick={() => act(target, "restart")}
              plan={plan("restart")}
            />
          )}
          {kind.restart && (
            <ActionButton
              name="Rollout status"
              keyHint="o"
              onClick={() => act(target, "rollout-status")}
              plan={plan("rollout-status")}
            />
          )}
          {kind.restart && (
            <ActionButton
              name="Set image"
              keyHint="i"
              onClick={() => void askFor(target, "image")}
            />
          )}
          {kind.restart && (
            <ActionButton
              name="Set env"
              keyHint="N"
              onClick={() => void askFor(target, "env")}
            />
          )}
          {kind.restart && (
            <ActionButton
              name="Pull policy"
              keyHint="p"
              onClick={() => void pullPolicy(target)}
            />
          )}
          {kind.name !== "events" && (
            <ActionButton
              name="Who manages it"
              keyHint="t"
              onClick={() => act(target, "trace")}
              plan={plan("trace")}
            />
          )}
          <ActionButton
            name="Edit in terminal"
            keyHint="E"
            onClick={() => act(target, "edit")}
            plan={plan("edit")}
          />
          <ActionButton
            name="Delete"
            keyHint="x"
            onClick={() => act(target, "delete")}
            plan={plan("delete")}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-4 py-2.5">
        {TABS.filter((t) => t !== "edit" || kind.name !== "events").map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn(
              "rounded-pill px-3 py-1 text-[0.8125rem] font-medium capitalize",
              tab === t
                ? "bg-nav-active text-nav-active-foreground"
                : "text-muted-foreground hover:bg-accent"
            )}
          >
            {t}
          </button>
        ))}
        <div className="flex-1" />
        {tab !== "details" && tab !== "edit" && (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => setRefresh((n) => n + 1)}
            aria-label="Load again"
          >
            <RotateCw className={cn(!shown && "animate-spin")} />
          </Button>
        )}
      </div>
      <div
        className={cn(
          "min-h-0 flex-1",
          tab === "edit" ? "flex flex-col" : "kw-scroll px-5 py-4"
        )}
      >
        {tab === "details" ? (
          <dl className="grid grid-cols-[minmax(7rem,max-content)_1fr] gap-x-4 gap-y-2.5 text-[0.8125rem]">
            {target.headers.map((h, i) => (
              <div key={h} className="contents">
                <dt className="text-muted-foreground">{h}</dt>
                <dd className="font-mono break-all">{target.row[i] || "—"}</dd>
              </div>
            ))}
          </dl>
        ) : tab === "edit" ? (
          <EditPanel key={targetKey(target)} target={target} />
        ) : (
          <pre
            className={cn(
              "font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap",
              shown && !shown.ok && "text-destructive"
            )}
          >
            {shown ? shown.text : "loading…"}
          </pre>
        )}
      </div>
    </>
  )
}
