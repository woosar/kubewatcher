import { FitAddon } from "@xterm/addon-fit"
import { Terminal } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import {
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  RotateCw,
  Square,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { api, events, type JournalEntry } from "@/lib/invocations"
import {
  MAX_LINES,
  early,
  editInConsole,
  get,
  rerunOutput,
  runTyped,
  set,
  setOutputLines,
  stopOutput,
  terminalSize,
  useStore,
} from "@/lib/store"
import { cn } from "@/lib/utils"

// ── log times ──────────────────────────────────────────────────────────────

const STAMP =
  /^(\[[^\]]*\] )?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})) (.*)$/

/** Splits a `--timestamps` log line into prefix, time (ms) and message. */
function parseLogLine(
  line: string
): { prefix: string; at: number; rest: string } | null {
  const m = STAMP.exec(line)
  if (!m) return null
  const at = Date.parse(m[2])
  return Number.isNaN(at) ? null : { prefix: m[1] ?? "", at, rest: m[3] }
}

function localTime(ms: number) {
  const d = new Date(ms)
  const pad = (n: number, w = 2) => String(n).padStart(w, "0")
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

const TIME_PRESETS = ["5m", "15m", "1h", "6h"]

function TimeFilterBar() {
  const output = useStore((s) => s.output)
  const [text, setText] = useState(output?.time?.label ?? "")
  const [error, setError] = useState<string | null>(null)
  const apply = async (value: string) => {
    setText(value)
    try {
      const time = await api.timeWindow(value)
      setError(null)
      set((s) => (s.output ? { output: { ...s.output, time } } : {}))
    } catch (e) {
      setError(String(e))
    }
  }
  return (
    <div className="flex items-center gap-1.5">
      <Clock className="size-3.5 text-muted-foreground" />
      {TIME_PRESETS.map((p) => (
        <Button
          key={p}
          size="xs"
          variant={output?.time?.label === p ? "secondary" : "ghost"}
          onClick={() => apply(p)}
        >
          {p}
        </Button>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void apply(text)
        }}
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="14:05-14:30"
          aria-label="Time window"
          aria-invalid={!!error}
          title={
            error ??
            "15m, 2h, 14:05, 14:05-14:30 or 2026-11-17 14:05; empty shows everything"
          }
          className="h-7 w-[11rem] font-mono text-xs"
        />
      </form>
      {output?.time && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() => apply("")}
          aria-label="Show all times"
        >
          <X />
        </Button>
      )}
    </div>
  )
}

/**
 * The output of describe, yaml, logs and typed commands. In the main window's console, or
 * alone in the logs window (`onDetach` missing there).
 */
export function OutputView({
  onDetach,
  empty = "Output of describe, yaml, logs and typed commands shows here.",
}: {
  onDetach?: () => void
  empty?: string
}) {
  const output = useStore((s) => s.output)
  const [follow, setFollow] = useState(true)
  const [wrap, setWrap] = useState(false)
  const [find, setFind] = useState("")
  const box = useRef<HTMLDivElement>(null)

  const shown = useMemo(() => {
    if (!output) return []
    const rows: { prefix: string; time: string | null; rest: string }[] = []
    let keep = true
    for (const line of output.lines) {
      const parsed = output.isLog ? parseLogLine(line) : null
      if (parsed && output.time) {
        keep =
          (output.time.from == null || parsed.at >= output.time.from) &&
          (output.time.to == null || parsed.at <= output.time.to)
      }
      if (!keep) continue
      if (find && !line.toLowerCase().includes(find.toLowerCase())) continue
      rows.push(
        parsed
          ? {
              prefix: parsed.prefix,
              time: localTime(parsed.at),
              rest: parsed.rest,
            }
          : { prefix: "", time: null, rest: line }
      )
    }
    return rows
  }, [output, find])

  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [shown, follow])

  if (!output)
    return <div className="p-6 text-sm text-muted-foreground">{empty}</div>
  const live = output.streamId != null
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <span
          className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
          title={output.command}
        >
          $ {output.command}
        </span>
        {output.isLog && <TimeFilterBar />}
        {onDetach && output.source && output.isLog && (
          <Button
            size="xs"
            variant={output.follows ? "secondary" : "outline"}
            title="Switch to the logs of whatever is selected"
            onClick={() =>
              set((s) =>
                s.output
                  ? { output: { ...s.output, follows: !s.output.follows } }
                  : {}
              )
            }
          >
            {output.follows ? "Follows selection" : "Pinned"}
          </Button>
        )}
        <Input
          value={find}
          onChange={(e) => setFind(e.target.value)}
          placeholder="Find"
          aria-label="Find in output"
          className="h-7 w-[9rem] text-xs"
        />
        {live && (
          <Button
            size="xs"
            variant={follow ? "secondary" : "outline"}
            onClick={() => setFollow(!follow)}
          >
            {follow ? "Following" : "Follow"}
          </Button>
        )}
        <Button
          size="xs"
          variant={wrap ? "secondary" : "outline"}
          onClick={() => setWrap(!wrap)}
        >
          Wrap
        </Button>
        {!live && (
          <>
            <Button
              size="xs"
              variant={output.every ? "secondary" : "outline"}
              onClick={() =>
                set((s) =>
                  s.output
                    ? {
                        output: {
                          ...s.output,
                          every: s.output.every ? null : 2,
                        },
                      }
                    : {}
                )
              }
            >
              {output.every ? `Watch ${output.every}s` : "Watch"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => rerunOutput()}
              aria-label="Run again"
            >
              <RotateCw className={cn(output.running && "animate-spin")} />
            </Button>
          </>
        )}
        <Button
          size="xs"
          variant="outline"
          onClick={() => navigator.clipboard.writeText(output.lines.join("\n"))}
        >
          Copy
        </Button>
        {live && (
          <Button size="xs" variant="destructive" onClick={() => stopOutput()}>
            <Square /> Stop
          </Button>
        )}
        {onDetach && output.source && output.isLog && (
          <Button
            size="xs"
            variant="outline"
            onClick={onDetach}
            title="Open the logs in their own window; they follow the selection"
          >
            <ExternalLink /> Window
          </Button>
        )}
      </div>
      <div
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          if (live)
            setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
        }}
        className={cn(
          "kw-scroll min-h-0 flex-1 px-4 py-2 font-mono text-[0.8125rem] leading-relaxed",
          wrap ? "break-all whitespace-pre-wrap" : "whitespace-pre",
          output.failed && "text-destructive"
        )}
      >
        {shown.map((row, i) => (
          <div key={i}>
            {row.prefix && <span className="text-chart-3">{row.prefix}</span>}
            {row.time && <span className="kw-log-time">{row.time} </span>}
            {row.rest}
          </div>
        ))}
        {output.running && !live && (
          <div className="text-muted-foreground">running…</div>
        )}
        {output.time && (
          <div className="mt-2 text-xs text-muted-foreground">
            time: {output.time.label} · {shown.length} of {output.lines.length}{" "}
            lines
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * Terminal output and exits that arrive before the view knows the terminal (its id comes back
 * from the command only after the process started, and the dock may still be closed). They
 * are kept here and shown once the terminal is the current one; nothing is dropped.
 */
const MAX_EARLY = 256 * 1024
const ptyEarly = new Map<number, string>()
const earlyExit = new Map<
  number,
  { id: number; ok: boolean; message: string }
>()
let view: {
  write: (data: string) => void
  exit: (e: { id: number; ok: boolean; message: string }) => void
} | null = null

void events.ptyData((e) => {
  if (view && e.id === get().terminal?.id) return view.write(e.data)
  ptyEarly.set(e.id, ((ptyEarly.get(e.id) ?? "") + e.data).slice(-MAX_EARLY))
})
void events.ptyExit((e) => {
  if (view && e.id === get().terminal?.id) return view.exit(e)
  earlyExit.set(e.id, e)
})

function TerminalView() {
  const terminal = useStore((s) => s.terminal)
  const host = useRef<HTMLDivElement>(null)
  const xterm = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", "Cascadia Code", ui-monospace, monospace',
      fontSize: 13,
      cursorBlink: true,
      convertEol: false,
      theme: { background: "#00000000" },
      allowTransparency: true,
    })
    const addon = new FitAddon()
    term.loadAddon(addon)
    term.open(host.current)
    xterm.current = term
    fit.current = addon
    const resize = () => {
      try {
        addon.fit()
        terminalSize.cols = term.cols
        terminalSize.rows = term.rows
        const t = get().terminal
        if (t && !t.ended) void api.terminalResize(t.id, term.cols, term.rows)
      } catch {
        /* not visible yet */
      }
    }
    const observer = new ResizeObserver(resize)
    observer.observe(host.current)
    const input = term.onData((data) => {
      const t = get().terminal
      if (t && !t.ended) void api.terminalWrite(t.id, data)
    })
    return () => {
      observer.disconnect()
      input.dispose()
      term.dispose()
    }
  }, [])

  useEffect(() => {
    const exit = (e: { id: number; ok: boolean; message: string }) => {
      const t = get().terminal
      if (e.id !== t?.id) return
      xterm.current?.writeln(
        `\r\n\x1b[2m[${e.ok ? "ended" : e.message}]\x1b[0m`
      )
      set({ terminal: { ...t, ended: true } })
    }
    view = { write: (data) => xterm.current?.write(data), exit }
    return () => {
      view = null
    }
  }, [])

  useEffect(() => {
    xterm.current?.reset()
    if (terminal) {
      xterm.current?.writeln(`\x1b[2m$ ${terminal.title}\x1b[0m`)
      const kept = ptyEarly.get(terminal.id)
      ptyEarly.delete(terminal.id)
      if (kept) xterm.current?.write(kept)
      const ended = earlyExit.get(terminal.id)
      earlyExit.delete(terminal.id)
      if (ended) view?.exit(ended)
    }
    xterm.current?.focus()
  }, [terminal?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {!terminal && (
        <div className="p-6 text-sm text-muted-foreground">
          Shells, kubectl edit and lines starting with ! open here.
        </div>
      )}
      <div
        ref={host}
        className={cn("min-h-0 flex-1 px-3 py-2", !terminal && "hidden")}
      />
    </div>
  )
}

function CommandsRun() {
  const changed = useStore((s) => s.changed)
  const [entries, setEntries] = useState<JournalEntry[]>([])
  useEffect(() => {
    let alive = true
    const load = () =>
      api.journal().then(
        (j) =>
          alive &&
          setEntries(
            j.entries
              .filter((e) => !e.auto)
              .slice(-200)
              .reverse()
          )
      )
    void load()
    const timer = setInterval(load, 2000)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [changed])
  return (
    <div className="kw-scroll min-h-0 flex-1 px-4 py-2 text-[0.8125rem]">
      {entries.map((e) => (
        <button
          key={e.id}
          type="button"
          onClick={() => editInConsole(e.command)}
          className="grid w-full grid-cols-[5rem_1fr_4rem_1.2rem] items-start gap-3 rounded-md px-2 py-1.5 text-left hover:bg-accent"
        >
          <span className="font-mono text-xs text-muted-foreground">
            {e.at.slice(11)}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="truncate">{e.origin}</span>
            <span className="truncate font-mono text-xs text-brand">
              $ {e.command}
            </span>
          </span>
          <span className="font-mono text-xs text-muted-foreground">
            {e.seconds != null ? `${e.seconds.toFixed(2)} s` : "…"}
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
        </button>
      ))}
    </div>
  )
}

/** The prompt: any kubectl, helm or flux command; shows alias expansions, Tab completes. */
function Prompt() {
  const text = useStore((s) => s.consoleText)
  const focus = useStore((s) => s.consoleFocus)
  const input = useRef<HTMLInputElement>(null)
  const [expanded, setExpanded] = useState("")
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [focused, setFocused] = useState(false)
  const history = useRef<string[]>([])
  const historyIndex = useRef<number | null>(null)

  useEffect(() => {
    if (focus > 0) input.current?.focus()
  }, [focus])

  useEffect(() => {
    let alive = true
    void api.complete(text).then((c) => {
      if (!alive) return
      setExpanded(c.expanded !== text.replace(/^!/, "") ? c.expanded : "")
      setSuggestions(text.trim() ? c.suggestions.slice(0, 8) : [])
    })
    return () => {
      alive = false
    }
  }, [text])

  const setText = (value: string) => set({ consoleText: value })
  return (
    <div className="relative">
      {suggestions.length > 0 && focused && (
        <div className="absolute bottom-[calc(100%+0.5rem)] left-6 z-20 flex w-[32rem] flex-col gap-0.5 rounded-xl border border-card-border bg-popover p-1.5 shadow-lg">
          {suggestions.map((s) => (
            <span
              key={s}
              className="truncate rounded-md px-2.5 py-1 font-mono text-[0.8125rem]"
            >
              {s}
            </span>
          ))}
          <span className="px-2.5 py-1 text-xs text-muted-foreground">
            Tab completes
          </span>
        </div>
      )}
      <form
        className="flex h-12 items-center gap-3 border-t border-border bg-card px-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (!text.trim()) return
          if (history.current.at(-1) !== text) history.current.push(text)
          historyIndex.current = null
          void runTyped(text)
          setText("")
          void api.resetCompletion()
        }}
      >
        <span className="font-mono font-semibold text-brand">:</span>
        <input
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={async (e) => {
            if (e.key === "Tab") {
              e.preventDefault()
              setText(await api.tabComplete(text, e.shiftKey))
            } else if (e.key === "ArrowUp" && history.current.length) {
              e.preventDefault()
              const i =
                historyIndex.current == null
                  ? history.current.length - 1
                  : Math.max(0, historyIndex.current - 1)
              historyIndex.current = i
              setText(history.current[i])
            } else if (e.key === "ArrowDown" && historyIndex.current != null) {
              e.preventDefault()
              const i = historyIndex.current + 1
              historyIndex.current = i < history.current.length ? i : null
              setText(historyIndex.current == null ? "" : history.current[i])
            } else if (e.key === "Escape") {
              setText("")
              input.current?.blur()
            } else {
              void api.resetCompletion()
            }
          }}
          placeholder="Type any kubectl, helm or flux command. Tab completes, ↑ recalls"
          className="min-w-0 flex-1 bg-transparent font-mono text-[0.85rem] outline-none placeholder:text-muted-foreground"
          aria-label="Command"
          spellCheck={false}
        />
        {expanded && (
          <span className="truncate font-mono text-[0.8125rem] text-muted-foreground">
            → {expanded}
          </span>
        )}
        <span className="hidden text-xs text-muted-foreground xl:inline">
          -f streams · watch -n 2 … repeats · !cmd opens a terminal
        </span>
      </form>
    </div>
  )
}

/** Streams lines into the output view and re-runs watched commands (per window). */
export function useOutputFeed() {
  const output = useStore((s) => s.output)
  useEffect(() => {
    const line = events.streamLine((e) => {
      if (e.id !== get().output?.streamId) {
        if (get().output?.streamId == null)
          early.lines.set(
            e.id,
            [...(early.lines.get(e.id) ?? []), e.line].slice(-MAX_LINES)
          )
        return
      }
      setOutputLines((lines) => {
        const next =
          lines.length >= MAX_LINES
            ? lines.slice(lines.length - MAX_LINES + 1)
            : lines.slice()
        next.push(e.line)
        return next
      })
    })
    const end = events.streamEnd((e) => {
      if (e.id !== get().output?.streamId) {
        if (get().output?.streamId == null) early.ended.set(e.id, e)
        return
      }
      setOutputLines((lines) => [...lines, `── ${e.message} ──`])
      set((s) =>
        s.output
          ? {
              output: {
                ...s.output,
                running: false,
                streamId: null,
                failed: !e.ok && s.output.failed,
              },
            }
          : {}
      )
    })
    return () => {
      void line.then((f) => f())
      void end.then((f) => f())
    }
  }, [])

  useEffect(() => {
    if (!output?.every || output.streamId != null) return
    const timer = setInterval(() => rerunOutput(true), output.every * 1000)
    return () => clearInterval(timer)
  }, [output?.every, output?.streamId, output?.plan])
}

export function ConsoleDock({ onDetachLogs }: { onDetachLogs: () => void }) {
  const open = useStore((s) => s.dockOpen)
  const tab = useStore((s) => s.dockTab)
  const output = useStore((s) => s.output)
  const terminal = useStore((s) => s.terminal)
  const [height, setHeight] = useState(26)
  useOutputFeed()

  const tabs: { id: "output" | "terminal" | "commands"; label: string }[] = [
    { id: "output", label: output ? output.title : "Output" },
    {
      id: "terminal",
      label: terminal ? `terminal: ${terminal.title}` : "Terminal",
    },
    { id: "commands", label: "Commands run" },
  ]
  return (
    <section
      aria-label="Console"
      className="flex shrink-0 flex-col border-t border-border bg-background/95"
    >
      {open && (
        <div className="flex flex-col" style={{ height: `${height}rem` }}>
          <div
            className="h-1.5 cursor-row-resize"
            onMouseDown={(e) => {
              const startY = e.clientY
              const start = height
              const rem = parseFloat(
                getComputedStyle(document.documentElement).fontSize
              )
              const move = (ev: MouseEvent) =>
                setHeight(
                  Math.min(
                    60,
                    Math.max(10, start + (startY - ev.clientY) / rem)
                  )
                )
              const up = () => {
                window.removeEventListener("mousemove", move)
                window.removeEventListener("mouseup", up)
              }
              window.addEventListener("mousemove", move)
              window.addEventListener("mouseup", up)
            }}
          />
          <div className="flex items-center gap-1 border-b border-border px-3 pb-1.5">
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => set({ dockTab: t.id })}
                className={cn(
                  "flex max-w-[22rem] items-center gap-2 truncate rounded-pill px-3 py-1 text-[0.8125rem] font-medium",
                  tab === t.id
                    ? "bg-nav-active text-nav-active-foreground"
                    : "text-muted-foreground hover:bg-accent"
                )}
              >
                {t.id === "output" && output?.streamId != null && (
                  <span className="size-1.5 rounded-full bg-positive" />
                )}
                <span className="truncate">{t.label}</span>
              </button>
            ))}
            <div className="flex-1" />
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => set({ dockOpen: false })}
              aria-label="Collapse console"
            >
              <ChevronDown />
            </Button>
          </div>
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              tab !== "output" && "hidden"
            )}
          >
            <OutputView onDetach={onDetachLogs} />
          </div>
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col",
              tab !== "terminal" && "hidden"
            )}
          >
            <TerminalView />
          </div>
          {tab === "commands" && <CommandsRun />}
        </div>
      )}
      {!open && (
        <div className="flex items-center gap-2 px-3 pt-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => set({ dockOpen: true })}
          >
            <ChevronUp /> Console
          </Button>
          {output?.streamId != null && (
            <span className="text-xs text-positive">● {output.title}</span>
          )}
        </div>
      )}
      <Prompt />
    </section>
  )
}
