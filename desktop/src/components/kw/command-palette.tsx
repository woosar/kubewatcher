import { Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { api } from "@/lib/invocations"
import {
  editInConsole,
  set,
  toggleAllNamespaces,
  useStore,
  type Page,
} from "@/lib/store"
import { cn } from "@/lib/utils"
import { workloadKind } from "@/pages/workloads"

interface Item {
  group: string
  label: string
  detail?: string
  keys?: string
  run: () => void
}

const go = (page: Page) => () => set({ page })
const kindView = (kind: string) => () => {
  workloadKind.requested = kind
  set((s) => ({
    page: "workloads",
    changed: s.page === "workloads" ? s.changed + 1 : s.changed,
  }))
}

/** Space + key opens a view, as in the terminal UI. */
export const LEADER: [string, string, () => void][] = [
  ["p", "Pods", kindView("pods")],
  ["d", "Deployments", kindView("deployments")],
  ["s", "Services", kindView("services")],
  ["i", "Ingresses", kindView("ingresses")],
  ["t", "StatefulSets", kindView("statefulsets")],
  ["D", "DaemonSets", kindView("daemonsets")],
  ["j", "Jobs", kindView("jobs")],
  ["J", "CronJobs", kindView("cronjobs")],
  ["c", "ConfigMaps", kindView("configmaps")],
  ["S", "Secrets", kindView("secrets")],
  ["v", "Volume claims", kindView("persistentvolumeclaims")],
  ["e", "Events", kindView("events")],
  ["N", "Nodes", kindView("nodes")],
  ["h", "Helm releases", go("helm")],
  ["F", "GitOps", go("gitops")],
  ["l", "History (commands run)", go("history")],
  ["x", "Clusters", go("clusters")],
  ["o", "Setup", go("setup")],
  ["a", "All namespaces ⇄ current", toggleAllNamespaces],
  ["?", "Cheatsheet", go("learn")],
  [
    ":",
    "Console",
    () => set((s) => ({ consoleFocus: s.consoleFocus + 1, dockOpen: true })),
  ],
]

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen)
  return (
    <Dialog open={open} onOpenChange={(o) => set({ paletteOpen: o })}>
      <DialogContent
        className="top-[18%] translate-y-0 gap-0 p-0 sm:max-w-[48rem]"
        showCloseButton={false}
      >
        {open && <PaletteBody />}
      </DialogContent>
    </Dialog>
  )
}

function PaletteBody() {
  const [query, setQuery] = useState("")
  const [active, setActive] = useState(0)
  const [cheats, setCheats] = useState<
    { command: string; description: string }[]
  >([])
  const [recent, setRecent] = useState<string[]>([])
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void api.cheatsheet().then(setCheats)
    void api.journal().then((j) =>
      setRecent(
        [
          ...new Set(
            j.entries
              .filter((e) => !e.auto)
              .map((e) => e.command)
              .reverse()
          ),
        ].slice(0, 30)
      )
    )
  }, [])

  const items = useMemo<Item[]>(() => {
    const all: Item[] = [
      ...LEADER.map(([key, label, run]) => ({
        group: "Go to",
        label,
        keys: `Space ${key}`,
        run,
      })),
      ...recent.map((c) => ({
        group: "Run again",
        label: c,
        run: () => editInConsole(c),
      })),
      ...cheats.map((c) => ({
        group: "Cheatsheet",
        label: c.command,
        detail: c.description,
        run: () => editInConsole(c.command),
      })),
    ]
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    return all
      .filter((i) =>
        words.every((w) =>
          `${i.label} ${i.detail ?? ""}`.toLowerCase().includes(w)
        )
      )
      .slice(0, 60)
  }, [query, cheats, recent])

  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" })
  }, [active])

  const choose = (item: Item | undefined) => {
    if (!item) return
    set({ paletteOpen: false })
    item.run()
  }
  return (
    <>
      <DialogTitle className="sr-only">Search, jump, or run</DialogTitle>
      <div className="flex items-center gap-3 border-b border-border px-4 py-3.5">
        <Search className="size-4.5 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setActive(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown")
              setActive((a) => Math.min(items.length - 1, a + 1))
            else if (e.key === "ArrowUp") setActive((a) => Math.max(0, a - 1))
            else if (e.key === "Enter" || e.key === "Tab") choose(items[active])
            else return
            e.preventDefault()
          }}
          placeholder="Views, commands you ran, the cheatsheet…"
          className="flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
        />
      </div>
      <div ref={list} className="kw-scroll max-h-[28rem] p-1.5">
        {items.map((item, i) => (
          <button
            key={`${item.group}-${item.label}-${i}`}
            type="button"
            onMouseEnter={() => setActive(i)}
            onClick={() => choose(item)}
            className={cn(
              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left",
              i === active && "bg-nav-active"
            )}
          >
            <span className="w-24 shrink-0 text-xs text-muted-foreground">
              {item.group}
            </span>
            <span
              className={cn(
                "flex min-w-0 flex-1 flex-col",
                item.group !== "Go to" && "font-mono text-[0.8125rem]"
              )}
            >
              <span className="truncate">{item.label}</span>
              {item.detail && (
                <span className="truncate font-sans text-xs text-muted-foreground">
                  {item.detail}
                </span>
              )}
            </span>
            {item.keys && <Kbd>{item.keys}</Kbd>}
          </button>
        ))}
      </div>
      <div className="flex gap-4 border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
        <span>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> move
        </span>
        <span>
          <Kbd>Enter</Kbd> go there, or put the command in the console
        </span>
      </div>
    </>
  )
}
