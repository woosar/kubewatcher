import { useEffect, useMemo, useRef, useState } from "react"
import { toast } from "sonner"

import {
  DataTable,
  EMPTY_TABLE,
  filterRows,
  keepSelection,
} from "@/components/kw/data-table"
import { InputDialog } from "@/components/kw/dialogs"
import { useColumns } from "@/components/kw/columns"
import { ResizableAside } from "@/components/kw/resizable-aside"
import { NamespacePicker, TopBar } from "@/components/kw/shell"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { api, cell } from "@/lib/invocations"
import { stepSelection, useFilterInput, usePageKeys } from "@/lib/keys"
import { runPlan, set, setNamespace, useStore } from "@/lib/store"
import { useList } from "@/lib/use-list"
import { cn } from "@/lib/utils"

export function HelmPage() {
  const namespace = useStore((s) => s.namespace)
  const [filter, setFilter] = useState("")
  const [picked, setPicked] = useState<number | null>(null)
  const [rollback, setRollback] = useState(false)
  const [tab, setTab] = useState<string>("status")
  const [inspect, setInspect] = useState<{ text: string; ok: boolean } | null>(
    null
  )
  const filterRef = useFilterInput()

  const { data, error, loading } = useList(
    (auto) => api.listHelm(namespace, auto),
    [namespace]
  )
  const table = data?.table ?? EMPTY_TABLE
  const { shown: columns, picker } = useColumns("helm", table)
  const visible = useMemo(() => filterRows(table, filter), [table, filter])
  const selected = keepSelection(picked, table, visible)

  const row = selected != null ? table.rows[selected] : undefined
  const release = row ? cell(table, row, "NAME") : ""
  const storage = selected != null ? (data?.storage[selected] ?? null) : null
  const managed = storage != null
  // Helm's `-n` means where its records are, which Flux can keep elsewhere.
  const ns =
    storage ?? (row ? cell(table, row, "NAMESPACE") : null) ?? namespace
  const revision = Number(row ? cell(table, row, "REVISION") : "1") || 1

  const plan = (action: string, input = "") =>
    api.planHelm(release, ns, managed, action, input)
  const act = async (action: string, input = "") => {
    if (!row) return
    try {
      await runPlan(await plan(action, input))
    } catch (e) {
      toast.error(String(e))
    }
  }
  const show = async (action: string) => {
    setTab(action)
    if (!row) return
    setInspect(null)
    const result = await api.runOnce(await plan(action))
    setInspect({ text: result.output, ok: result.ok })
  }
  // The open tab follows the selection: loaded when the release changes.
  const shownFor = useRef("")
  useEffect(() => {
    if (!row || shownFor.current === `${release}/${ns}`) return
    shownFor.current = `${release}/${ns}`
    queueMicrotask(() => void show(tab))
  })
  const setSelected = (row: number | null) => setPicked(row)

  usePageKeys((e) => {
    const next = stepSelection(e, visible, selected)
    if (next !== undefined) {
      setSelected(next)
      return true
    }
    const map: Record<string, () => void> = {
      Enter: () => void show("status"),
      s: () => void show("status"),
      v: () => void show("values"),
      V: () => void show("all-values"),
      m: () => void show("manifest"),
      N: () => void show("notes"),
      h: () => void show("history"),
      b: () => setRollback(true),
      x: () => act("uninstall"),
      Delete: () => act("uninstall"),
    }
    const f = map[e.key]
    if (!f) return false
    f()
    return true
  })

  const hidden =
    (data?.storageNamespaces.length ?? 0) > 0 &&
    namespace !== null &&
    !data?.storageNamespaces.includes(namespace)
  const tabs: [string, string, string][] = [
    ["status", "Status", "s"],
    ["values", "Values", "v"],
    ["all-values", "All values", "V"],
    ["manifest", "Manifest", "m"],
    ["notes", "Notes", "N"],
    ["history", "History", "h"],
  ]
  return (
    <>
      <TopBar>
        <NamespacePicker />
      </TopBar>
      <main className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col gap-3.5 px-6 py-5">
          <div className="flex items-center gap-2.5">
            <h1 className="font-heading text-xl font-bold">Releases</h1>
            <span className="rounded-pill bg-muted px-2.5 py-0.5 text-xs">
              {table.rows.length}
            </span>
            {loading && (
              <span className="text-xs text-muted-foreground">loading…</span>
            )}
            <div className="flex-1" />
            <Input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter  /"
              className="w-[18rem]"
              aria-label="Filter"
            />
            {picker}
          </div>
          {(data?.storageNamespaces.length ?? 0) > 0 && (
            <div className="flex items-center gap-3 rounded-xl border border-warning/30 bg-warning/8 px-4 py-3 text-[0.8125rem]">
              <span className="flex-1">
                {hidden
                  ? `Flux keeps its Helm records in ${data?.storageNamespaces.join(", ")}, so its releases don't show under this namespace.`
                  : `Flux keeps its Helm records in ${data?.storageNamespaces.join(", ")}. It may undo what you change here: steer those releases from GitOps.`}
              </span>
              {hidden ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setNamespace(null)}
                >
                  Show all namespaces
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => set({ page: "gitops" })}
                >
                  Open GitOps
                </Button>
              )}
            </div>
          )}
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
                onSelect={setSelected}
                columns={columns}
                empty={loading ? "Loading…" : "No releases here."}
              />
            )}
          </div>
          <span className="truncate font-mono text-xs text-muted-foreground">
            $ {data?.command}
          </span>
        </section>
        {row && (
          <ResizableAside id="helm" label="Inspector">
            <div className="flex flex-col gap-3 border-b border-border px-5 pt-5 pb-3.5">
              <span className="text-xs text-muted-foreground">
                Helm release · {cell(table, row, "NAMESPACE")}
                {managed ? ` · records in ${storage}` : ""}
              </span>
              <div className="flex items-center gap-2.5">
                <span className="truncate font-heading text-[1.35rem] font-bold">
                  {release}
                </span>
                {managed && (
                  <span className="rounded-pill bg-secondary px-2.5 py-0.5 text-xs text-secondary-foreground">
                    managed by Flux
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRollback(true)}
                >
                  Roll back… <Kbd>b</Kbd>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => act("uninstall")}
                >
                  Uninstall… <Kbd>x</Kbd>
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1 border-b border-border px-4 py-2.5">
              {tabs.map(([id, title, key]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => show(id)}
                  className={cn(
                    "flex items-center gap-1.5 rounded-pill px-3 py-1 text-[0.8125rem] font-medium",
                    tab === id
                      ? "bg-nav-active text-nav-active-foreground"
                      : "text-muted-foreground hover:bg-accent"
                  )}
                >
                  {title}{" "}
                  <span className="font-mono text-[0.6875rem] opacity-60">
                    {key}
                  </span>
                </button>
              ))}
            </div>
            <pre
              className={cn(
                "kw-scroll min-h-0 flex-1 px-5 py-4 font-mono text-[0.8125rem] leading-relaxed whitespace-pre-wrap",
                inspect && !inspect.ok && "text-destructive"
              )}
            >
              {inspect ? inspect.text : "loading…"}
            </pre>
          </ResizableAside>
        )}
      </main>
      <InputDialog
        open={rollback}
        title={`Roll back ${release}`}
        description={
          managed
            ? "Flux manages this release: its next upgrade replaces a rollback. For a lasting one, change the chart or values in its source."
            : undefined
        }
        label="Revision"
        hint="the revision to go back to (History lists them)"
        initial={String(Math.max(1, revision - 1))}
        submit="Continue"
        onClose={() => setRollback(false)}
        onSubmit={async (value) => {
          setRollback(false)
          await act("rollback", value)
        }}
      />
    </>
  )
}
