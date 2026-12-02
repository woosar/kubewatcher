import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"

import { useColumns } from "@/components/kw/columns"
import { ResizableAside } from "@/components/kw/resizable-aside"
import {
  DataTable,
  EMPTY_TABLE,
  filterRows,
  keepSelection,
} from "@/components/kw/data-table"
import { CommandBlock, InputDialog } from "@/components/kw/dialogs"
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
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import {
  api,
  cell,
  type ChainLink,
  type FluxKindInfo,
  type FluxRef,
  type Template,
} from "@/lib/invocations"
import { stepSelection, useFilterInput, usePageKeys } from "@/lib/keys"
import {
  confirm,
  editInConsole,
  refreshStatus,
  runPlan,
  set,
  useStore,
} from "@/lib/store"
import { useList } from "@/lib/use-list"
import { cn } from "@/lib/utils"

const GROUPS: [string, string[]][] = [
  ["Apply to the cluster", ["kustomizations", "helmreleases"]],
  [
    "Sources",
    [
      "git sources",
      "helm repositories",
      "oci sources",
      "helm charts",
      "buckets",
    ],
  ],
  ["Notifications", ["alerts", "alert providers", "receivers"]],
  [
    "Image automation",
    ["image repositories", "image policies", "image updates"],
  ],
]

/** The last folder a Kustomization was compared with. */
let diffPath = ""

function FinishExperiment({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const experiment = useStore((s) => s.experiment)
  if (!experiment) return null
  const finish = async (resume: boolean) => {
    try {
      toast.success(await api.finishExperiment(resume))
      onClose()
      set((s) => ({ changed: s.changed + 1 }))
      void refreshStatus()
    } catch (e) {
      toast.error(String(e))
    }
  }
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[52rem]">
        <DialogHeader>
          <DialogTitle className="text-lg">
            Finish the experiment on {experiment.label}
          </DialogTitle>
          <DialogDescription>
            What you changed meanwhile, and what each way out does.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-5">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold">
              Your changes since it started
            </span>
            <div className="kw-scroll flex max-h-64 flex-col gap-1 rounded-lg border border-border p-2 font-mono text-xs">
              {experiment.changes.length === 0 && (
                <span className="text-muted-foreground">
                  No changes recorded.
                </span>
              )}
              {experiment.changes.map((c, i) => (
                <span key={i} className="break-all">
                  {c}
                </span>
              ))}
            </div>
            <div className="rounded-lg border border-info/30 bg-info/10 px-3 py-2.5 text-[0.8125rem] leading-relaxed">
              {experiment.resumeEffect}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <span className="text-xs font-semibold">Resuming runs</span>
            <CommandBlock command={experiment.resume.command} />
            <span className="mt-2 text-xs text-muted-foreground">
              Switching cluster stays blocked while the experiment runs, since
              its resume would hit the wrong cluster.
            </span>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Not yet
          </Button>
          <Button variant="outline" onClick={() => finish(false)}>
            Keep it suspended
          </Button>
          <Button onClick={() => finish(true)}>Resume now</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function CreateSheet({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const [templates, setTemplates] = useState<Template[]>([])
  const [template, setTemplate] = useState(0)
  const [values, setValues] = useState<string[]>([])
  const [command, setCommand] = useState<{
    command: string
    error: string | null
    savePath: string | null
  } | null>(null)
  const [yaml, setYaml] = useState("")

  useEffect(() => {
    void api.fluxTemplates().then((t) => {
      setTemplates(t)
      setValues(t[0]?.fields.map((f) => f.default) ?? [])
    })
  }, [])
  useEffect(() => {
    if (values.length)
      void api.fluxCreateCommand(template, values).then(setCommand)
  }, [template, values])

  const pick = (i: number) => {
    setYaml("")
    setTemplate(i)
    setValues(templates[i].fields.map((f) => f.default))
  }
  const fields = templates[template]?.fields ?? []
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-[64rem] max-w-[90vw] sm:max-w-[64rem]">
        <SheetHeader>
          <SheetTitle className="text-lg">Create a Flux object</SheetTitle>
          <SheetDescription>
            Builds a flux create … --export command. It only prints YAML or
            writes a new file: nothing reaches the cluster until you commit it.
          </SheetDescription>
        </SheetHeader>
        <div className="flex gap-1 px-4">
          {templates.map((t, i) => (
            <button
              key={t.title}
              type="button"
              onClick={() => pick(i)}
              className={cn(
                "rounded-pill px-3 py-1 text-[0.8125rem] font-medium",
                i === template
                  ? "bg-nav-active text-nav-active-foreground"
                  : "text-muted-foreground hover:bg-accent"
              )}
            >
              {t.title}
            </button>
          ))}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-6 px-4">
          <form
            className="kw-scroll flex flex-col gap-4"
            onSubmit={(e) => e.preventDefault()}
          >
            {fields.map((f, i) => (
              <div key={f.label} className="flex flex-col gap-1.5">
                <Label htmlFor={`f-${i}`}>
                  {f.label}{" "}
                  {!f.required && (
                    <span className="font-normal text-muted-foreground">
                      optional
                    </span>
                  )}
                </Label>
                <Input
                  id={`f-${i}`}
                  value={values[i] ?? ""}
                  onChange={(e) => {
                    setYaml("")
                    setValues(
                      values.map((v, j) => (j === i ? e.target.value : v))
                    )
                  }}
                  className={f.label === "Save to" ? "font-mono" : undefined}
                />
                <span className="text-xs text-muted-foreground">{f.hint}</span>
              </div>
            ))}
          </form>
          <div className="flex min-h-0 flex-col gap-3">
            <span className="text-xs font-semibold">Command</span>
            {command?.error ? (
              <div className="text-sm text-destructive">{command.error}</div>
            ) : (
              <CommandBlock command={command?.command ?? ""} />
            )}
            <span className="text-xs font-semibold">YAML</span>
            <pre className="kw-scroll min-h-0 flex-1 rounded-lg border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed">
              {yaml ||
                "Preview runs flux with --export once the form is valid."}
            </pre>
          </div>
        </div>
        <div className="flex items-center gap-2 border-t border-border p-4">
          <span className="text-xs text-muted-foreground">
            Nothing is applied to the cluster.
          </span>
          <div className="flex-1" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="outline"
            disabled={!!command?.error}
            onClick={async () => {
              try {
                setYaml(await api.fluxCreatePreview(template, values))
              } catch (e) {
                toast.error(String(e))
              }
            }}
          >
            Preview YAML
          </Button>
          <Button
            disabled={!!command?.error || !command?.savePath}
            onClick={async () => {
              try {
                if (
                  await runPlan(await api.planFluxCreateWrite(template, values))
                )
                  onClose()
              } catch (e) {
                toast.error(String(e))
              }
            }}
          >
            Write file…
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  )
}

export function GitOpsPage() {
  const [kinds, setKinds] = useState<FluxKindInfo[]>([])
  const [label, setLabel] = useState("overview")
  const [problemsOnly, setProblemsOnly] = useState(false)
  const [filter, setFilter] = useState("")
  const [picked, setPicked] = useState<number | null>(null)
  const [chain, setChain] = useState<ChainLink[] | null>(null)
  const [diffOpen, setDiffOpen] = useState(false)
  const [finishOpen, setFinishOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const experiment = useStore((s) => s.experiment)
  const filterRef = useFilterInput()

  useEffect(() => {
    void api.fluxKinds().then(setKinds)
  }, [])
  const kind = kinds.find((k) => k.label === label)
  const { data, error, loading } = useList(
    (auto) => api.listFlux(label, problemsOnly, auto),
    [label, problemsOnly]
  )
  const table = data?.table ?? EMPTY_TABLE
  const { shown: columns, picker } = useColumns(`flux.${label}`, table)
  const visible = useMemo(() => filterRows(table, filter), [table, filter])
  const selected = keepSelection(picked, table, visible)
  const setSelected = (row: number | null) => {
    setPicked(row)
    setChain(null)
  }

  const object: FluxRef | null =
    selected != null ? (data?.refs[selected] ?? null) : null
  const selectedKind = kinds.find((k) => k.kind === object?.kind) ?? kind

  const act = async (action: string, input = "") => {
    if (!object)
      return toast.error(
        `No ${kind?.overview ? "Flux object" : label} selected`
      )
    try {
      await runPlan(await api.planFlux(object, action, input))
    } catch (e) {
      toast.error(String(e))
    }
  }
  const kindAction = async (action: string) => {
    const namespaces = [
      ...new Set(
        table.rows.map((r) => cell(table, r, "NAMESPACE")).filter(Boolean)
      ),
    ]
    try {
      await runPlan(await api.planFluxKind(label, namespaces, action))
    } catch (e) {
      toast.error(String(e))
    }
  }
  const startExperiment = async () => {
    if (!object) return
    const plan = await api.planExperiment(object)
    if (await runPlanQuestion(plan.confirm ?? "", plan.command)) {
      try {
        toast.success(await api.startExperiment(object))
        set((s) => ({ changed: s.changed + 1 }))
        void refreshStatus()
      } catch (e) {
        toast.error(String(e))
      }
    }
  }
  const runPlanQuestion = async (question: string, command: string) => {
    const answer = await confirm({
      title: question,
      argv: [],
      command,
      run: "change",
      confirm: question,
      origin: "",
    })
    if (answer === "edit") editInConsole(command)
    return answer === "run"
  }
  const showChain = async () => {
    if (!object) return
    try {
      const links = await api.fluxChain(object)
      if (links.length === 0)
        toast(
          `${object.kind} ${object.name} depends on nothing: it is where the chain starts`
        )
      setChain(links)
    } catch (e) {
      toast.error(String(e))
    }
  }

  usePageKeys((e) => {
    const next = stepSelection(e, visible, selected)
    if (next !== undefined) {
      setSelected(next)
      return true
    }
    const map: Record<string, () => void> = {
      Enter: () => act("describe"),
      d: () => act("describe"),
      y: () => act("yaml"),
      r: () => act("reconcile"),
      Z: () => act("reset"),
      F: () => act("force"),
      v: () => act("values"),
      h: () => act("history"),
      i: () => act("status"),
      f: () => void showChain(),
      p: () =>
        object?.advice
          ? editInConsole(object.advice[1])
          : toast(`${object?.name ?? "It"} is healthy: nothing to suggest`),
      D: () =>
        object?.kind === "Kustomization"
          ? setDiffOpen(true)
          : toast.error("flux diff only works for Kustomizations"),
      X: () => (experiment ? setFinishOpen(true) : void startExperiment()),
      s: () => act("suspend"),
      u: () => act("resume"),
      e: () => act("events"),
      l: () => act("logs"),
      t: () => act("tree"),
      a: () => kind?.overview && setProblemsOnly(!problemsOnly),
      S: () => kindAction("suspend-all"),
      U: () => kindAction("resume-all"),
      C: () => kindAction("check"),
      K: () => kindAction("controllers"),
      c: () => setCreateOpen(true),
    }
    const f = map[e.key]
    if (!f) return false
    f()
    return true
  })

  const kindButton = (k: FluxKindInfo) => (
    <button
      key={k.label}
      type="button"
      onClick={() => {
        setLabel(k.label)
        setSelected(null)
      }}
      className={cn(
        "flex h-8 items-center rounded-lg px-2.5 text-left text-[0.8125rem] capitalize",
        k.label === label
          ? "bg-nav-active font-semibold text-nav-active-foreground"
          : "hover:bg-accent"
      )}
    >
      {k.overview ? "Everything" : k.label}
    </button>
  )

  return (
    <>
      <TopBar>
        <span className="text-[0.8125rem] text-muted-foreground">
          All namespaces
        </span>
      </TopBar>
      <main className="flex min-h-0 flex-1">
        <nav
          aria-label="Flux kinds"
          className="kw-scroll flex w-[14.5rem] shrink-0 flex-col border-r border-border px-3 py-2"
        >
          {kinds.filter((k) => k.overview).map(kindButton)}
          {GROUPS.map(([title, labels]) => (
            <div key={title} className="flex flex-col">
              <span className="px-2.5 pt-3.5 pb-1.5 text-[0.6875rem] font-semibold tracking-widest text-muted-foreground uppercase">
                {title}
              </span>
              {kinds.filter((k) => labels.includes(k.label)).map(kindButton)}
            </div>
          ))}
          <div className="flex-1" />
          <div className="mt-4 flex flex-col gap-2 rounded-xl border border-card-border bg-card p-3">
            <span className="text-xs font-semibold">Controllers</span>
            <div className="flex gap-1.5">
              <Button
                size="xs"
                variant="outline"
                onClick={() => kindAction("controllers")}
              >
                Health <Kbd>K</Kbd>
              </Button>
              <Button
                size="xs"
                variant="outline"
                onClick={() => kindAction("check")}
              >
                flux check <Kbd>C</Kbd>
              </Button>
            </div>
          </div>
        </nav>
        <section className="flex min-w-0 flex-1 flex-col gap-3.5 px-6 py-5">
          <div className="flex items-center gap-2.5">
            <h1 className="font-heading text-xl font-bold capitalize">
              {kind?.overview ? "Everything Flux manages" : label}
            </h1>
            {kind?.overview && (
              <div className="ml-2 flex gap-0.5 rounded-pill border border-border bg-muted/50 p-0.5">
                <button
                  type="button"
                  onClick={() => setProblemsOnly(true)}
                  className={cn(
                    "rounded-pill px-3 py-0.5 text-[0.8125rem]",
                    problemsOnly && "bg-nav-active text-nav-active-foreground"
                  )}
                >
                  Problems only
                </button>
                <button
                  type="button"
                  onClick={() => setProblemsOnly(false)}
                  className={cn(
                    "rounded-pill px-3 py-0.5 text-[0.8125rem]",
                    !problemsOnly && "bg-nav-active text-nav-active-foreground"
                  )}
                >
                  All
                </button>
              </div>
            )}
            {loading && (
              <span className="text-xs text-muted-foreground">loading…</span>
            )}
            <div className="flex-1" />
            {!kind?.overview && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => kindAction("suspend-all")}
                >
                  Suspend all <Kbd>S</Kbd>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => kindAction("resume-all")}
                >
                  Resume all <Kbd>U</Kbd>
                </Button>
              </>
            )}
            <Input
              ref={filterRef}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter  /"
              className="w-[15rem]"
              aria-label="Filter"
            />
            {picker}
            <Button
              size="sm"
              variant="outline"
              onClick={() => setCreateOpen(true)}
            >
              Create… <Kbd>c</Kbd>
            </Button>
          </div>
          <div className="kw-scroll min-h-0 flex-1 rounded-xl border border-card-border bg-card">
            {error ? (
              <pre className="p-4 font-mono text-sm whitespace-pre-wrap text-muted-foreground">
                {error}
              </pre>
            ) : (
              <DataTable
                table={table}
                visible={visible}
                selected={selected}
                onSelect={setSelected}
                onOpen={() => act("describe")}
                columns={columns}
                rowClassName={(row) =>
                  cell(table, row, "SUSPENDED") === "True"
                    ? "text-warning/80"
                    : undefined
                }
                empty={
                  loading
                    ? "Loading…"
                    : problemsOnly
                      ? "Nothing is failing or suspended."
                      : "No objects of this kind."
                }
              />
            )}
          </div>
          <span className="truncate font-mono text-xs text-muted-foreground">
            $ {data?.command}
          </span>
        </section>
        <ResizableAside
          id="gitops"
          label="Inspector"
          className="kw-scroll gap-4 px-5 py-5"
        >
          {object ? (
            <>
              <div className="flex flex-col gap-2.5">
                <span className="text-xs text-muted-foreground">
                  {object.kind}
                  {object.namespace ? ` · ${object.namespace}` : ""}
                  {selectedKind?.controller
                    ? ` · ${selectedKind.controller}`
                    : ""}
                </span>
                <div className="flex items-center gap-2.5">
                  <span className="truncate font-heading text-[1.35rem] font-bold">
                    {object.name}
                  </span>
                  {object.suspended ? (
                    <span className="rounded-pill bg-warning/15 px-2.5 py-0.5 text-xs text-warning">
                      Suspended
                    </span>
                  ) : object.ready === "True" ? (
                    <span className="rounded-pill bg-positive/15 px-2.5 py-0.5 text-xs text-positive">
                      Ready
                    </span>
                  ) : (
                    <span className="rounded-pill bg-destructive/15 px-2.5 py-0.5 text-xs text-destructive">
                      Not ready
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedKind?.reconcile && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => act("reconcile")}
                    >
                      Reconcile <Kbd>r</Kbd>
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act(object.suspended ? "resume" : "suspend")}
                  >
                    {object.suspended ? "Resume" : "Suspend"}{" "}
                    <Kbd>{object.suspended ? "u" : "s"}</Kbd>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      experiment ? setFinishOpen(true) : startExperiment()
                    }
                  >
                    {experiment ? "Finish experiment" : "Start experiment"}{" "}
                    <Kbd>X</Kbd>
                  </Button>
                  <Button size="sm" variant="outline" onClick={showChain}>
                    Depends on <Kbd>f</Kbd>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act("events")}
                  >
                    Events <Kbd>e</Kbd>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act("logs")}
                  >
                    Logs <Kbd>l</Kbd>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act("describe")}
                  >
                    Describe <Kbd>d</Kbd>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => act("yaml")}
                  >
                    YAML <Kbd>y</Kbd>
                  </Button>
                  {(object.kind === "HelmRelease" ||
                    object.kind === "Kustomization") && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("values")}
                      >
                        {object.kind === "HelmRelease" ? "Values" : "Vars"}{" "}
                        <Kbd>v</Kbd>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("history")}
                      >
                        History <Kbd>h</Kbd>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("status")}
                      >
                        Status <Kbd>i</Kbd>
                      </Button>
                    </>
                  )}
                  {object.kind === "HelmRelease" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("reset")}
                      >
                        Reset failures <Kbd>Z</Kbd>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("force")}
                      >
                        Force upgrade <Kbd>F</Kbd>
                      </Button>
                    </>
                  )}
                  {object.kind === "Kustomization" && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDiffOpen(true)}
                      >
                        Diff with folder <Kbd>D</Kbd>
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => act("tree")}
                      >
                        Tree <Kbd>t</Kbd>
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {object.advice && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-destructive/30 bg-destructive/8 p-4">
                  <span className="text-[0.8125rem] leading-relaxed">
                    {object.advice[0]}
                  </span>
                  <span className="text-xs font-semibold">Next step</span>
                  <CommandBlock command={object.advice[1]} />
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      onClick={() => editInConsole(object.advice![1])}
                    >
                      Put in console <Kbd>p</Kbd>
                    </Button>
                  </div>
                </div>
              )}
              {chain && chain.length > 0 && (
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-semibold">Depends on</span>
                  {chain.map((l) => (
                    <button
                      key={`${l.kind}/${l.namespace}/${l.name}`}
                      type="button"
                      onClick={() => {
                        if (!l.label)
                          return toast.error(
                            `kubewatcher has no list for ${l.kind} objects`
                          )
                        setLabel(l.label)
                        setFilter(l.name)
                      }}
                      className="flex items-center gap-3 rounded-lg border border-border px-3 py-2 text-left text-[0.8125rem] hover:bg-accent"
                    >
                      <span className="w-28 shrink-0 text-xs text-muted-foreground">
                        {l.role}
                      </span>
                      <span className="w-36 shrink-0 text-xs text-muted-foreground">
                        {l.kind}
                      </span>
                      <b className="flex-1 truncate">{l.name}</b>
                      <span className="text-xs text-muted-foreground">
                        {l.namespace}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-semibold">
                  What a {object.kind} does
                </span>
                <span className="text-[0.8125rem] leading-relaxed text-muted-foreground">
                  {selectedKind?.card}
                </span>
              </div>
              {object.message && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold">Flux says</span>
                  <span className="font-mono text-xs leading-relaxed break-all text-muted-foreground">
                    {object.message}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold capitalize">
                {kind?.overview ? "Everything" : kind?.label}
              </span>
              <span className="text-[0.8125rem] leading-relaxed text-muted-foreground">
                {kind?.card}
              </span>
              {kind?.controller && (
                <span className="text-xs text-muted-foreground">
                  Handled by the {kind.controller}.
                </span>
              )}
            </div>
          )}
        </ResizableAside>
      </main>
      <InputDialog
        open={diffOpen}
        title={`Compare ${object?.name ?? ""} with a local folder`}
        description="flux diff shows what applying the folder would change. Read-only."
        label="Folder"
        hint="the folder this Kustomization applies, in your checkout"
        initial={diffPath}
        submit="Compare"
        onClose={() => setDiffOpen(false)}
        onSubmit={async (value) => {
          diffPath = value
          setDiffOpen(false)
          await act("diff", value)
        }}
      />
      <FinishExperiment
        open={finishOpen}
        onClose={() => setFinishOpen(false)}
      />
      <CreateSheet open={createOpen} onClose={() => setCreateOpen(false)} />
    </>
  )
}
