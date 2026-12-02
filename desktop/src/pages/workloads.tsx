import { emit } from "@tauri-apps/api/event"
import { useEffect, useMemo, useState } from "react"

import { useColumns } from "@/components/kw/columns"
import {
  DataTable,
  EMPTY_TABLE,
  filterRows,
  keepSelection,
} from "@/components/kw/data-table"
import { Inspector } from "@/components/kw/inspector"
import { ResizableAside } from "@/components/kw/resizable-aside"
import { NamespacePicker, TopBar } from "@/components/kw/shell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, cell, type KindInfo } from "@/lib/invocations"
import { stepSelection, useFilterInput, usePageKeys } from "@/lib/keys"
import { get, set, toggleAllNamespaces, useStore } from "@/lib/store"
import { useList } from "@/lib/use-list"
import { cn } from "@/lib/utils"
import { EVENTS, published, targetKey, type Target } from "@/lib/view"
import {
  act,
  inspectorKeys,
  kindLabel as label,
  openDetached,
} from "@/lib/workload-actions"

const GROUPS = ["Workloads", "Network", "Config", "Storage", "Cluster"]

/** The kind the Space menu or the palette asked for. */
export const workloadKind = { requested: null as string | null }

/** Shares the selection with the detached views (logs, inspector). */
function publish(target: Target | null) {
  published.target = target
  void emit(EVENTS.target, target)
}

export function WorkloadsPage() {
  const namespace = useStore((s) => s.namespace)
  const detached = useStore((s) => s.detached)
  const [kinds, setKinds] = useState<KindInfo[]>([])
  const [kindName, setKindName] = useState(
    workloadKind.requested ?? "deployments"
  )
  const [filter, setFilter] = useState("")
  const [picked, setPicked] = useState<number | null>(null)
  const filterRef = useFilterInput()

  useEffect(() => {
    void api.kinds().then(setKinds)
  }, [])
  const requested = useStore((s) => s.changed)
  useEffect(() => {
    const kind = workloadKind.requested
    if (kind) {
      workloadKind.requested = null
      queueMicrotask(() => setKindName(kind))
    }
  }, [requested])

  const kind = kinds.find((k) => k.name === kindName)
  const { data, error, loading } = useList(
    (auto) => api.listResources(kindName, namespace, auto),
    [kindName, namespace]
  )
  const table = data?.table ?? EMPTY_TABLE
  const { shown: columns, picker } = useColumns(kindName, table)
  const visible = useMemo(() => filterRows(table, filter), [table, filter])
  const selected = keepSelection(picked, table, visible)
  const pickKind = (name: string) => {
    setKindName(name)
    setPicked(null)
  }

  const row = selected != null ? table.rows[selected] : undefined
  const name = row ? cell(table, row, "NAME") : ""
  const rowNamespace = kind?.namespaced
    ? cell(table, row ?? [], "NAMESPACE") || namespace
    : null
  const target = useMemo<Target | null>(
    () =>
      row && kind
        ? { kind, name, namespace: rowNamespace, headers: table.headers, row }
        : null,
    [row, kind, name, rowNamespace, table.headers]
  )

  // The detached views follow the selection (and see its row refresh).
  const targetJson = JSON.stringify(target)
  useEffect(() => {
    publish(target)
  }, [targetJson]) // eslint-disable-line react-hooks/exhaustive-deps

  // Logs in the console switch to the newly selected pod or workload.
  const key = targetKey(target)
  useEffect(() => {
    const output = get().output
    const source = output?.source
    if (!target || !target.kind.logs || !output?.follows || !source) return
    if (get().detached.logs) return
    if (
      targetKey(target) ===
      `${source.kind}/${source.namespace ?? ""}/${source.name}`
    )
      return
    const action =
      source.action === "previous-logs" && target.kind.name === "pods"
        ? "previous-logs"
        : "logs"
    void act(target, action)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const detachInspector = () => {
    set((s) => ({ detached: { ...s.detached, inspector: true } }))
    void openDetached("inspector", () =>
      set((s) => ({ detached: { ...s.detached, inspector: false } }))
    )
  }

  usePageKeys((e) => {
    const next = stepSelection(e, visible, selected)
    if (next !== undefined) {
      setPicked(next)
      return true
    }
    if (!kind) return false
    if (e.key === "[" || e.key === "]") {
      const step = e.key === "[" ? kinds.length - 1 : 1
      pickKind(kinds[(kinds.indexOf(kind) + step) % kinds.length].name)
      return true
    }
    const f = target && inspectorKeys(target)[e.key]
    if (!f) return false
    f()
    return true
  })

  return (
    <>
      <TopBar>
        <NamespacePicker />
        <Button
          size="sm"
          variant="ghost"
          onClick={toggleAllNamespaces}
          title="All namespaces ⇄ the one before"
        >
          {namespace === null ? "Back to one namespace" : "All namespaces"}
        </Button>
      </TopBar>
      <main className="flex min-h-0 flex-1">
        <nav
          aria-label="Kinds"
          className="kw-scroll flex w-[14.5rem] shrink-0 flex-col border-r border-border px-3 py-2"
        >
          {GROUPS.map((g) => (
            <div key={g} className="flex flex-col">
              <span className="px-2.5 pt-3.5 pb-1.5 text-[0.6875rem] font-semibold tracking-widest text-muted-foreground uppercase">
                {g}
              </span>
              {kinds
                .filter((k) => k.group === g)
                .map((k) => (
                  <button
                    key={k.name}
                    type="button"
                    onClick={() => pickKind(k.name)}
                    className={cn(
                      "flex h-8 items-center justify-between rounded-lg px-2.5 text-left text-[0.8125rem]",
                      k.name === kindName
                        ? "bg-nav-active font-semibold text-nav-active-foreground"
                        : "hover:bg-accent"
                    )}
                  >
                    {label(k.name)}
                    {!k.namespaced && (
                      <span className="text-[0.6875rem] text-muted-foreground">
                        cluster
                      </span>
                    )}
                  </button>
                ))}
            </div>
          ))}
        </nav>
        <section className="flex min-w-0 flex-1 flex-col gap-3.5 px-6 py-5">
          <div className="flex items-center gap-2.5">
            <h1 className="font-heading text-xl font-bold">
              {label(kindName)}
            </h1>
            <span className="rounded-pill bg-muted px-2.5 py-0.5 text-xs">
              {table.rows.length}{" "}
              {kind?.namespaced
                ? namespace
                  ? `in ${namespace}`
                  : "in all namespaces"
                : "in the cluster"}
            </span>
            {loading && (
              <span className="text-xs text-muted-foreground">loading…</span>
            )}
            <div className="flex-1" />
            <Input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by name, image, label  /"
              className="w-[18rem]"
              aria-label="Filter"
            />
            {picker}
          </div>
          <div className="kw-scroll min-h-0 flex-1 rounded-xl border border-card-border bg-card">
            {error ? (
              <pre className="p-4 font-mono text-sm whitespace-pre-wrap text-destructive">
                {error}
              </pre>
            ) : (
              <DataTable
                table={table}
                visible={visible}
                selected={selected}
                onSelect={setPicked}
                onOpen={() => target && act(target, "describe")}
                columns={columns}
                empty={loading ? "Loading…" : `No ${kindName} here.`}
              />
            )}
          </div>
          <span className="truncate font-mono text-xs text-muted-foreground">
            $ {data?.command}
          </span>
        </section>
        {target && !detached.inspector && (
          <ResizableAside id="workloads" label="Inspector">
            <Inspector target={target} onDetach={detachInspector} />
          </ResizableAside>
        )}
      </main>
    </>
  )
}
