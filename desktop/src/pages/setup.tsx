import { useEffect, useState } from "react"
import { toast } from "sonner"

import { DataTable, statusTone } from "@/components/kw/data-table"
import { DiagnosticLogButton } from "@/components/kw/diagnostic-log"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api, type InstallPlan, type ToolRow } from "@/lib/invocations"
import { get, runPlan, set, useStore } from "@/lib/store"

/** Where the tools run: on Windows a WSL distribution, which can be picked here. */
export function WhereItRuns() {
  const env = useStore((s) => s.env)
  if (!env) return null
  const switchTo = async (distro: string) => {
    try {
      set({ env: await api.setDistro(distro), changed: Date.now() })
      toast.success(`Using ${distro || "WSL's default distribution"}`)
    } catch (e) {
      toast.error(String(e))
    }
  }
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-card-border bg-card p-4.5">
      <div className="flex items-center gap-3">
        <b>Where kubectl, helm and flux run</b>
        <span className="rounded-pill bg-muted px-2.5 py-0.5 text-xs">
          {env.mode === "wsl"
            ? "WSL"
            : env.mode === "macos"
              ? "macOS"
              : "Linux"}
        </span>
        <div className="flex-1" />
        <DiagnosticLogButton />
      </div>
      {env.mode === "wsl" ? (
        <>
          <span className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            On Windows every command runs inside a WSL distribution, with its
            own home ({env.home || "?"}), its own kubeconfig files and its own
            tools. kubewatcher installs and updates the tools there.
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[0.8125rem]">Distribution</span>
            <Select
              value={env.distro || "__default__"}
              onValueChange={(v) => switchTo(v === "__default__" ? "" : v)}
            >
              <SelectTrigger className="h-8 w-[16rem]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__default__">WSL's default</SelectItem>
                {env.distros.map((d) => (
                  <SelectItem key={d} value={d}>
                    {d}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </>
      ) : (
        <span className="text-[0.8125rem] text-muted-foreground">
          Right here, as {env.home}.
        </span>
      )}
      {env.problem && (
        <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/8 p-3 text-[0.8125rem]">
          <span>{env.problem}</span>
          {env.mode === "wsl" && (
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() =>
                  api
                    .installWsl()
                    .then(() =>
                      toast(
                        "Follow the WSL installer, restart if it asks, then open kubewatcher again"
                      )
                    )
                    .catch((e) => toast.error(String(e)))
                }
              >
                Install WSL
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => set({ env: await api.start() })}
              >
                Check again
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function SetupPage() {
  const locked = useStore((s) => s.locked)
  const env = useStore((s) => s.env)
  const [tools, setTools] = useState<ToolRow[]>([])
  const [checking, setChecking] = useState(false)
  const [plan, setPlan] = useState<InstallPlan | null>(null)

  const check = async (latest: boolean) => {
    setChecking(true)
    try {
      const rows = await api.tooling(latest)
      setTools(rows)
      const missing = rows.some((t) => t.state === "missing")
      if (get().locked && !missing)
        toast.success("Everything is installed; kubewatcher is ready")
      set({ locked: missing })
    } catch (e) {
      toast.error(String(e))
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    if (!env?.problem) queueMicrotask(() => void check(false))
  }, [env])

  const askInstall = async (names: string[]) => {
    try {
      setPlan(await api.planInstall(names))
    } catch (e) {
      toast.error(String(e))
    }
  }
  const install = async () => {
    if (!plan) return
    setPlan(null)
    if (plan.shell) {
      try {
        toast.success(await api.writeShellWiring())
      } catch (e) {
        toast.error(String(e))
      }
    }
    if (plan.command) {
      await runPlan({
        title: plan.title.replace(/\?$/, ""),
        argv: plan.command,
        command: plan.command.join(" "),
        run: "change-stream",
        confirm: null,
        origin: "Tooling ▸ install",
      })
    }
    await check(false)
  }

  const outdated = tools.filter((t) => t.needsInstall).map((t) => t.name)
  const table = {
    headers: ["TOOL", "INSTALLED", "LATEST", "LOCATION", "STATE"],
    rows: tools.map((t) => [
      t.name,
      t.installed,
      t.latest,
      t.location,
      t.state,
    ]),
  }
  const missing = tools.filter((t) => t.state === "missing").length
  return (
    <>
      <TopBar />
      <main className="kw-scroll flex min-h-0 flex-1 gap-6 px-8 py-6">
        <section className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <h1 className="font-heading text-2xl font-bold">
              {locked
                ? `${missing} thing${missing === 1 ? " is" : "s are"} missing before kubewatcher can work`
                : "Tools"}
            </h1>
            <span className="max-w-[56rem] text-sm leading-relaxed text-muted-foreground">
              kubewatcher doesn't talk to the cluster itself. It runs the same
              tools you would, installed into ~/.local/bin, and every download,
              checksum and install command is shown before it runs.
            </span>
          </div>
          <WhereItRuns />
          <div className="rounded-xl border border-card-border bg-card">
            <DataTable
              table={table}
              visible={table.rows.map((_, i) => i)}
              selected={null}
              onSelect={(i) =>
                tools[i].needsInstall && askInstall([tools[i].name])
              }
              rowClassName={(row) =>
                statusTone(row[4]) === "text-destructive"
                  ? "text-destructive"
                  : statusTone(row[4]) === "text-warning"
                    ? "text-warning"
                    : undefined
              }
              empty={
                env?.problem
                  ? "Nothing can be checked until the environment works."
                  : "Checking…"
              }
            />
          </div>
          <div className="flex items-center gap-3">
            <Button
              disabled={!outdated.length}
              onClick={() => askInstall(outdated)}
            >
              {outdated.length
                ? `Install and update everything (${outdated.length})`
                : "Everything is installed and up to date"}
            </Button>
            <Button
              variant="outline"
              disabled={checking}
              onClick={() => check(true)}
            >
              {checking ? "Checking…" : "Check again"}
            </Button>
            <span className="text-xs text-muted-foreground">
              Click a missing or outdated row to install just that one. System
              packages are left to your package manager.
            </span>
          </div>
          {tools.some((t) => t.problem) && (
            <div className="flex flex-col gap-1 text-xs text-muted-foreground">
              {tools
                .filter((t) => t.problem)
                .map((t) => (
                  <span key={t.name}>
                    {t.name}: {t.problem}
                  </span>
                ))}
            </div>
          )}
        </section>
      </main>
      <Dialog open={!!plan} onOpenChange={(o) => !o && setPlan(null)}>
        <DialogContent className="sm:max-w-[52rem]">
          <DialogHeader>
            <DialogTitle className="text-lg">{plan?.title}</DialogTitle>
            <DialogDescription>
              Exactly what happens. Progress streams into the console; each step
              lands in History.
            </DialogDescription>
          </DialogHeader>
          <div className="kw-scroll flex max-h-[28rem] flex-col gap-2">
            {plan?.lines.map((l, i) =>
              l.startsWith("$ ") ? (
                <CommandBlock
                  key={i}
                  command={l.slice(2)}
                  className="text-xs"
                />
              ) : (
                <span key={i} className="text-[0.8125rem]">
                  {l}
                </span>
              )
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setPlan(null)}>
              Cancel
            </Button>
            <Button onClick={install}>Do it</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
