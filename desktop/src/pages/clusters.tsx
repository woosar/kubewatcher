import { useEffect, useState } from "react"
import { toast } from "sonner"

import { CommandBlock } from "@/components/kw/dialogs"
import { TopBar } from "@/components/kw/shell"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import { api, cell, events } from "@/lib/invocations"
import { stepSelection, usePageKeys } from "@/lib/keys"
import { refreshStatus, runPlan, set, terminalSize } from "@/lib/store"
import { useList } from "@/lib/use-list"
import { cn } from "@/lib/utils"

const MANUAL = [
  {
    label: "Name",
    hint: "unique across all kubeconfig files, e.g. teststand1",
  },
  {
    label: "Server",
    hint: "IP, host or URL; 10.5.15.183 becomes https://10.5.15.183:6443",
  },
  { label: "Namespace", hint: "empty means default" },
  {
    label: "Client certificate data",
    hint: "client-certificate-data (base64, one line)",
    secret: true,
  },
  {
    label: "Client key data",
    hint: "client-key-data (base64, one line)",
    secret: true,
  },
]
const K3S = [
  {
    label: "Name",
    hint: "unique across all kubeconfig files, e.g. teststand3",
  },
  { label: "IP", hint: "IP of the k3s server; replaces 0.0.0.0 in k3s.yaml" },
  { label: "User", hint: "your ssh login on that machine" },
]

function AddSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<"manual" | "k3s">("manual")
  const [manual, setManual] = useState(["", "", "", "", ""])
  const [k3s, setK3s] = useState(["", "", ""])
  const [preview, setPreview] = useState<{
    file: string
    masked: string
  } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    if (mode !== "manual") return
    api
      .previewContext(manual)
      .then((p) => {
        setPreview(p)
        setProblem(null)
      })
      .catch((e) => {
        setPreview(null)
        setProblem(String(e))
      })
  }, [manual, mode])

  useEffect(() => {
    const done = events.k3sImported((r) => {
      if (r.Ok) {
        toast.success(r.Ok)
        set((s) => ({ changed: s.changed + 1 }))
      } else toast.error(r.Err ?? "import failed")
    })
    return () => void done.then((f) => f())
  }, [])

  const fields = mode === "manual" ? MANUAL : K3S
  const values = mode === "manual" ? manual : k3s
  const setValue = (i: number, v: string) =>
    mode === "manual"
      ? setManual(manual.map((x, j) => (j === i ? v : x)))
      : setK3s(k3s.map((x, j) => (j === i ? v : x)))

  const submit = async () => {
    try {
      if (mode === "manual") {
        toast.success(await api.addContext(manual))
        set((s) => ({ changed: s.changed + 1 }))
      } else {
        const id = await api.importK3s(
          k3s,
          terminalSize.cols,
          terminalSize.rows
        )
        set({
          terminal: {
            id,
            title: `ssh ${k3s[2]}@${k3s[1]} sudo cat /etc/rancher/k3s/k3s.yaml`,
            ended: false,
          },
          dockOpen: true,
          dockTab: "terminal",
        })
        toast("Type the ssh and sudo passwords in the terminal below")
      }
      onClose()
    } catch (e) {
      toast.error(String(e))
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-[38rem] sm:max-w-[38rem]">
        <SheetHeader>
          <SheetTitle className="text-lg">Add a cluster</SheetTitle>
          <SheetDescription>
            Written as a cluster, a user and a context of the same name into a
            kubeconfig file of its own in ~/.kube/config.d.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4">
          <div className="inline-flex gap-0.5 rounded-pill border border-border bg-muted/50 p-0.5">
            <button
              type="button"
              onClick={() => setMode("manual")}
              className={cn(
                "rounded-pill px-3 py-1 text-[0.8125rem]",
                mode === "manual" && "bg-nav-active text-nav-active-foreground"
              )}
            >
              Enter details
            </button>
            <button
              type="button"
              onClick={() => setMode("k3s")}
              className={cn(
                "rounded-pill px-3 py-1 text-[0.8125rem]",
                mode === "k3s" && "bg-nav-active text-nav-active-foreground"
              )}
            >
              Fetch from a k3s server
            </button>
          </div>
        </div>
        <form
          className="kw-scroll flex min-h-0 flex-1 flex-col gap-4 px-4"
          onSubmit={(e) => {
            e.preventDefault()
            void submit()
          }}
        >
          {fields.map((f, i) => (
            <div key={f.label} className="flex flex-col gap-1.5">
              <Label htmlFor={`c-${i}`}>{f.label}</Label>
              {"secret" in f && f.secret ? (
                <Textarea
                  id={`c-${i}`}
                  value={values[i]}
                  onChange={(e) => setValue(i, e.target.value)}
                  className="h-16 resize-none font-mono text-xs [-webkit-text-security:disc]"
                  spellCheck={false}
                />
              ) : (
                <Input
                  id={`c-${i}`}
                  value={values[i]}
                  onChange={(e) => setValue(i, e.target.value)}
                />
              )}
              <span className="text-xs text-muted-foreground">{f.hint}</span>
            </div>
          ))}
          {mode === "manual" ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold">This runs</span>
              {preview ? (
                <CommandBlock command={preview.masked} className="text-xs" />
              ) : (
                <span className="text-xs text-muted-foreground">{problem}</span>
              )}
              {preview && (
                <span className="text-xs text-muted-foreground">
                  into {preview.file} · TLS not verified · secrets never reach
                  History
                </span>
              )}
            </div>
          ) : (
            <span className="text-xs leading-relaxed text-muted-foreground">
              Runs ssh -t {k3s[2] || "<user>"}@{k3s[1] || "<ip>"} sudo cat
              /etc/rancher/k3s/k3s.yaml in the terminal (you type the ssh and
              sudo passwords there), keeps the client certificate and key, and
              writes the context. TLS not verified.
            </span>
          )}
        </form>
        <div className="flex justify-end gap-2 border-t border-border p-4">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={mode === "manual" && !preview}>
            {mode === "manual"
              ? `Add ${manual[0] || "cluster"}`
              : "Fetch and add"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function ClustersPage() {
  const [adding, setAdding] = useState(false)
  const [splitting, setSplitting] = useState(false)
  const [selected, setSelected] = useState(0)
  const { data, error, reload } = useList(() => api.listContexts(), [])
  const table = data?.table ?? { headers: [], rows: [] }

  useEffect(() => {
    if (!data) return
    set((s) => ({
      currentContext: data.current,
      ...(s.currentContext !== data.current
        ? { namespace: data.namespace ?? "default" }
        : {}),
    }))
  }, [data])

  const act = async (name: string, action: string) => {
    try {
      const ok = await runPlan(await api.planContext(name, action))
      if (ok && action === "use") {
        set({ currentContext: name })
        void reload()
        void refreshStatus()
      }
    } catch (e) {
      toast.error(String(e))
    }
  }

  const rows = table.rows.map((_, i) => i)
  usePageKeys((e) => {
    const next = stepSelection(e, rows, selected)
    if (next != null) {
      setSelected(next)
      return true
    }
    const name = table.rows[selected]
      ? cell(table, table.rows[selected], "NAME")
      : ""
    const map: Record<string, () => void> = {
      Enter: () => act(name, "use"),
      i: () => act(name, "info"),
      v: () => act(name, "version"),
      a: () => setAdding(true),
      x: () => act(name, "remove"),
      S: () => data?.splitLines.length && setSplitting(true),
    }
    const f = map[e.key]
    if (!f || !name) return false
    f()
    return true
  })

  return (
    <>
      <TopBar />
      <main className="kw-scroll flex min-h-0 flex-1 flex-col gap-4 px-7 py-6">
        <div className="flex items-center gap-2.5">
          <div className="flex flex-col gap-1">
            <h1 className="font-heading text-xl font-bold">Clusters</h1>
            <span className="text-[0.8125rem] text-muted-foreground">
              One kubeconfig file per context in ~/.kube/config.d. KUBECONFIG is
              set to all of them for every command.
            </span>
          </div>
          <div className="flex-1" />
          <Button onClick={() => setAdding(true)}>Add cluster</Button>
        </div>
        {(data?.splitLines.length ?? 0) > 0 && (
          <div className="flex items-center gap-4 rounded-xl border border-warning/30 bg-warning/8 px-4 py-3.5">
            <div className="flex flex-1 flex-col gap-0.5 text-[0.8125rem]">
              <b className="text-warning">
                Some kubeconfig files hold several contexts
              </b>
              <span className="text-muted-foreground">
                Give each its own file so clusters can be added and removed
                cleanly. A backup is written first; ~/.kube/config keeps only
                current-context, since kubectx and kubens write there.
              </span>
            </div>
            <Button variant="outline" onClick={() => setSplitting(true)}>
              Review the split…
            </Button>
          </div>
        )}
        {error && (
          <pre className="font-mono text-sm whitespace-pre-wrap text-destructive">
            {error}
          </pre>
        )}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(30rem,1fr))] gap-4">
          {table.rows.map((row, i) => {
            const name = cell(table, row, "NAME")
            const current = cell(table, row, "CURRENT") === "*"
            const file = cell(table, row, "FILE")
            const shared = (data?.splitLines ?? []).some(
              (l) => file && l.startsWith(file + " ")
            )
            return (
              <article
                key={name}
                onClick={() => setSelected(i)}
                className={cn(
                  "flex flex-col gap-3 rounded-xl border bg-card p-4.5",
                  current ? "border-positive/50" : "border-card-border",
                  selected === i && "ring-2 ring-ring/50"
                )}
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      current ? "bg-positive" : "bg-muted-foreground/40"
                    )}
                  />
                  <b className="text-base">{name}</b>
                  {current && (
                    <span className="rounded-pill bg-positive/15 px-2 py-0.5 text-xs text-positive">
                      current
                    </span>
                  )}
                  {shared && (
                    <span className="rounded-pill bg-warning/15 px-2 py-0.5 text-xs text-warning">
                      shares a file
                    </span>
                  )}
                </div>
                <dl className="grid grid-cols-[6.5rem_1fr] gap-x-3 gap-y-1.5 text-[0.8125rem]">
                  <dt className="text-muted-foreground">Server</dt>
                  <dd className="truncate font-mono text-xs">
                    {cell(table, row, "SERVER") || "—"}
                  </dd>
                  <dt className="text-muted-foreground">Namespace</dt>
                  <dd>{cell(table, row, "NAMESPACE") || "default"}</dd>
                  <dt className="text-muted-foreground">File</dt>
                  <dd className="truncate font-mono text-xs">{file || "—"}</dd>
                </dl>
                <div className="flex gap-2">
                  {!current && (
                    <Button size="sm" onClick={() => act(name, "use")}>
                      Switch to it
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act(name, "info")}
                  >
                    Cluster info
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act(name, "version")}
                  >
                    Version
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act(name, "remove")}
                  >
                    Remove…
                  </Button>
                </div>
              </article>
            )
          })}
        </div>
      </main>
      <AddSheet open={adding} onClose={() => setAdding(false)} />
      <Dialog open={splitting} onOpenChange={setSplitting}>
        <DialogContent className="sm:max-w-[44rem]">
          <DialogHeader>
            <DialogTitle>
              Give every context its own file in ~/.kube/config.d?
            </DialogTitle>
            <DialogDescription>
              File contents hold credentials and never reach History.
            </DialogDescription>
          </DialogHeader>
          <pre className="rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {data?.splitLines.join("\n")}
          </pre>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setSplitting(false)}>
              Cancel
            </Button>
            <Button
              onClick={async () => {
                setSplitting(false)
                try {
                  toast.success(await api.splitContexts())
                } catch (e) {
                  toast.error(String(e))
                }
                void reload()
              }}
            >
              Split them
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
