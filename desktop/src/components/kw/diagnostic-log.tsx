import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { api } from "@/lib/invocations"
import { cn } from "@/lib/utils"

/**
 * The diagnostic log: every process the app started, exactly as Windows got it
 * (wsl.exe, its arguments and the PATH/KUBECONFIG passed in), how it ended with
 * its output, and which kubeconfig files were found where.
 */
export function DiagnosticLogButton({
  size = "sm",
}: {
  size?: "xs" | "sm"
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size={size} variant="outline" onClick={() => setOpen(true)}>
        Diagnostic log
      </Button>
      {open && <DiagnosticLogDialog onClose={() => setOpen(false)} />}
    </>
  )
}

function DiagnosticLogDialog({ onClose }: { onClose: () => void }) {
  const [entries, setEntries] = useState<string[]>([])
  const [file, setFile] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [problemsOnly, setProblemsOnly] = useState(false)

  useEffect(() => {
    let alive = true
    const load = () =>
      api.diagnosticLog().then((log) => {
        if (!alive) return
        setEntries(log.entries)
        setFile(log.file)
      })
    void load()
    const timer = setInterval(load, 1500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  const shown = useMemo(() => {
    const words = search.toLowerCase().split(/\s+/).filter(Boolean)
    return entries.filter(
      (e) =>
        (!problemsOnly || / (FAIL|WARN) /.test(e)) &&
        words.every((w) => e.toLowerCase().includes(w))
    )
  }, [entries, search, problemsOnly])

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex h-[85vh] flex-col sm:max-w-[min(90vw,80rem)]">
        <DialogHeader>
          <DialogTitle className="text-lg">Diagnostic log</DialogTitle>
          <DialogDescription>
            Every process kubewatcher started, exactly as Windows got it, with
            how it ended and what it printed, plus which kubeconfig files were
            found where.{file ? ` Saved in ${file}.` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-3">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search"
            className="w-[18rem]"
            aria-label="Search the log"
          />
          <label className="flex items-center gap-2 text-[0.8125rem]">
            <Switch checked={problemsOnly} onCheckedChange={setProblemsOnly} />
            Problems only
          </label>
          <div className="flex-1" />
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              navigator.clipboard
                .writeText(shown.join("\n"))
                .then(() => toast.success("Copied"))
            }
          >
            Copy
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!file}
            onClick={() =>
              api.openDiagnosticLog().catch((e) => toast.error(String(e)))
            }
          >
            Open file
          </Button>
        </div>
        <div className="kw-scroll min-h-0 flex-1 rounded-lg border border-card-border bg-card p-3 font-mono text-xs">
          {shown.length === 0 && (
            <div className="p-6 text-center text-muted-foreground">
              Nothing yet.
            </div>
          )}
          {shown.map((e, i) => (
            <pre
              key={i}
              className={cn(
                "border-b border-border/50 py-1.5 break-all whitespace-pre-wrap",
                / FAIL /.test(e)
                  ? "text-destructive"
                  : / WARN /.test(e)
                    ? "text-warning"
                    : ""
              )}
            >
              {e}
            </pre>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
