import { useEffect, useMemo, useState } from "react"

import { DiagnosticLogButton } from "@/components/kw/diagnostic-log"
import { CommandBlock } from "@/components/kw/dialogs"
import { TopBar } from "@/components/kw/shell"
import { ThemePicker } from "@/components/theme-picker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Switch } from "@/components/ui/switch"
import { api, type JournalEntry } from "@/lib/invocations"
import { useFilterInput } from "@/lib/keys"
import { editInConsole, useStore } from "@/lib/store"
import { cn } from "@/lib/utils"
import { WhereItRuns } from "@/pages/setup"

export function HistoryPage() {
  const changed = useStore((s) => s.changed)
  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [file, setFile] = useState<string | null>(null)
  const [changesOnly, setChangesOnly] = useState(false)
  const [hideAuto, setHideAuto] = useState(true)
  const [search, setSearch] = useState("")
  const [open, setOpen] = useState<number | null>(null)
  const filterRef = useFilterInput()

  useEffect(() => {
    let alive = true
    const load = () =>
      api.journal().then((j) => {
        if (!alive) return
        setEntries(j.entries.slice().reverse())
        setFile(j.file)
      })
    void load()
    const timer = setInterval(load, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [changed])

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    return entries.filter(
      (e) =>
        (!changesOnly || e.change) &&
        (!hideAuto || !e.auto) &&
        words.every((w) => `${e.command} ${e.origin}`.toLowerCase().includes(w))
    )
  }, [entries, changesOnly, hideAuto, search])

  return (
    <>
      <TopBar />
      <main className="flex min-h-0 flex-1 flex-col gap-4 px-7 py-6">
        <div className="flex items-center gap-3">
          <div className="flex flex-col gap-1">
            <h1 className="font-heading text-xl font-bold">
              Every command kubewatcher ran
            </h1>
            <span className="text-[0.8125rem] text-muted-foreground">
              With time, duration and result. Saved as one log per day
              {file ? ` in ${file}` : ""}.
            </span>
          </div>
          <div className="flex-1" />
          <div className="flex gap-0.5 rounded-pill border border-border bg-muted/50 p-0.5">
            <button
              type="button"
              onClick={() => setChangesOnly(false)}
              className={cn(
                "rounded-pill px-3 py-1 text-[0.8125rem]",
                !changesOnly && "bg-nav-active text-nav-active-foreground"
              )}
            >
              Everything
            </button>
            <button
              type="button"
              onClick={() => setChangesOnly(true)}
              className={cn(
                "rounded-pill px-3 py-1 text-[0.8125rem]",
                changesOnly && "bg-nav-active text-nav-active-foreground"
              )}
            >
              Changes only
            </button>
          </div>
          <label className="flex items-center gap-2 text-[0.8125rem]">
            <Switch checked={hideAuto} onCheckedChange={setHideAuto} /> Hide
            automatic refreshes
          </label>
          <Input
            ref={filterRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search commands  /"
            className="w-[16rem]"
            aria-label="Search"
          />
          <DiagnosticLogButton />
        </div>
        <div className="kw-scroll min-h-0 flex-1 rounded-xl border border-card-border bg-card">
          <div className="sticky top-0 grid grid-cols-[6rem_6rem_1fr_5rem_2rem] gap-4 border-b border-border bg-card px-4.5 py-2.5 text-xs font-semibold text-muted-foreground">
            <span>Time</span>
            <span>Kind</span>
            <span>What and how</span>
            <span>Took</span>
            <span />
          </div>
          {shown.length === 0 && (
            <div className="p-8 text-center text-sm text-muted-foreground">
              Nothing yet.
            </div>
          )}
          {shown.map((e) => (
            <div
              key={e.id}
              onClick={() => setOpen(open === e.id ? null : e.id)}
              className={cn(
                "grid cursor-default grid-cols-[6rem_6rem_1fr_5rem_2rem] items-start gap-4 border-b border-border/60 px-4.5 py-3 hover:bg-accent/50",
                open === e.id && "bg-accent/40"
              )}
            >
              <span className="font-mono text-xs text-muted-foreground">
                {e.at.slice(11)}
                {e.repeats > 1 ? ` ×${e.repeats}` : ""}
              </span>
              <span
                className={cn(
                  "justify-self-start rounded-pill px-2 py-0.5 text-xs",
                  e.change
                    ? "bg-warning/15 text-warning"
                    : "bg-muted text-muted-foreground"
                )}
              >
                {e.kind}
              </span>
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-[0.8125rem]">{e.origin}</span>
                <span className="font-mono text-xs break-all text-brand">
                  $ {e.command}
                </span>
                {open === e.id && (
                  <div className="mt-1.5 flex flex-col gap-2">
                    {e.summary && (
                      <span
                        className={cn(
                          "font-mono text-xs",
                          e.ok === false
                            ? "text-destructive"
                            : "text-muted-foreground"
                        )}
                      >
                        → {e.summary}
                      </span>
                    )}
                    <div className="flex gap-2">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => editInConsole(e.command)}
                      >
                        Put in console
                      </Button>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => navigator.clipboard.writeText(e.command)}
                      >
                        Copy
                      </Button>
                    </div>
                  </div>
                )}
              </div>
              <span className="font-mono text-xs text-muted-foreground">
                {e.seconds != null ? `${e.seconds.toFixed(2)} s` : "running"}
              </span>
              <span
                className={
                  e.ok == null
                    ? "text-warning"
                    : e.ok
                      ? "text-positive"
                      : "text-destructive"
                }
              >
                {e.ok == null ? "…" : e.ok ? "✓" : "✗"}
              </span>
            </div>
          ))}
        </div>
      </main>
    </>
  )
}

export function LearnPage() {
  const namespace = useStore((s) => s.namespace)
  const [entries, setEntries] = useState<
    { section: string; command: string; description: string }[]
  >([])
  const [section, setSection] = useState("all")
  const [search, setSearch] = useState("")
  const filterRef = useFilterInput()
  useEffect(() => {
    void api.cheatsheet().then(setEntries)
  }, [])
  const sections = useMemo(
    () => [...new Set(entries.map((e) => e.section))],
    [entries]
  )
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  const shown = entries.filter(
    (e) =>
      (section === "all" || e.section === section) &&
      words.every((w) =>
        `${e.section} ${e.command} ${e.description}`.toLowerCase().includes(w)
      )
  )
  const withNs = (command: string) =>
    namespace ? command.replaceAll("<ns>", namespace) : command
  const keys: [string, string][] = [
    ["1 – 7", "pages"],
    ["Ctrl K", "search, jump, run"],
    ["Space p / d / …", "pods, deployments, …"],
    [":", "console"],
    ["/", "filter"],
    ["w", "live refresh"],
    ["j k", "move"],
    ["d y l", "describe, yaml, logs"],
    ["e  E", "shell, edit"],
    ["x", "delete"],
    ["y e n", "in confirms"],
    ["Esc", "close"],
  ]
  return (
    <>
      <TopBar />
      <main className="flex min-h-0 flex-1 gap-6 px-7 py-6">
        <section className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex items-center gap-3">
            <div className="flex flex-col gap-1">
              <h1 className="font-heading text-xl font-bold">Cheatsheet</h1>
              <span className="text-[0.8125rem] text-muted-foreground">
                kubectl, helm and flux, each explained in one line. Try it puts
                one in the console with your namespace filled in.
              </span>
            </div>
            <div className="flex-1" />
            <Input
              ref={filterRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search  /"
              className="w-[20rem]"
              aria-label="Search the cheatsheet"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {["all", ...sections].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSection(s)}
                className={cn(
                  "rounded-pill px-3 py-1 text-[0.8125rem] capitalize",
                  s === section
                    ? "bg-nav-active font-medium text-nav-active-foreground"
                    : "text-muted-foreground hover:bg-accent"
                )}
              >
                {s === "alias" ? "aliases" : s}
              </button>
            ))}
          </div>
          <div className="kw-scroll grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(30rem,1fr))] gap-3.5">
            {shown.map((e, i) => (
              <article
                key={i}
                className="flex flex-col gap-2.5 rounded-xl border border-card-border bg-card p-4"
              >
                <span className="text-[0.8125rem] font-semibold">
                  {e.description}
                </span>
                <CommandBlock command={withNs(e.command)} className="text-xs" />
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted-foreground capitalize">
                    {e.section}
                  </span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => editInConsole(withNs(e.command))}
                  >
                    Try it
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </section>
        <aside className="flex w-[24rem] shrink-0 flex-col gap-3 rounded-xl border border-card-border bg-card p-4.5">
          <h2 className="font-heading text-[0.95rem] font-semibold">
            Keyboard
          </h2>
          {keys.map(([k, what]) => (
            <div
              key={k}
              className="flex items-center justify-between text-[0.8125rem]"
            >
              <Kbd>{k}</Kbd>
              <span className="text-muted-foreground">{what}</span>
            </div>
          ))}
        </aside>
      </main>
    </>
  )
}

export function SettingsPage() {
  return (
    <>
      <TopBar />
      <main className="kw-scroll flex min-h-0 flex-1 flex-col gap-5 px-8 py-6">
        <h1 className="font-heading text-xl font-bold">Settings</h1>
        <div className="max-w-[56rem]">
          <WhereItRuns />
        </div>
        <div className="flex max-w-[56rem] items-center gap-4 rounded-xl border border-card-border bg-card p-4.5">
          <div className="flex flex-1 flex-col gap-1">
            <b>Appearance</b>
            <span className="text-[0.8125rem] text-muted-foreground">
              Theme and light or dark mode, saved on this device.
            </span>
          </div>
          <ThemePicker />
        </div>
      </main>
    </>
  )
}
