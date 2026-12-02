import { toast } from "sonner"

import { InputDialog } from "@/components/kw/dialogs"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { api } from "@/lib/invocations"
import { runPlan, set, useStore } from "@/lib/store"
import { lastEnv, planFor } from "@/lib/workload-actions"

/** The questions workload actions ask (replicas, images, env, ports) and the pod picker. */
export function WorkloadDialogs() {
  const ask = useStore((s) => s.ask)
  const pods = useStore((s) => s.pods)
  return (
    <>
      <InputDialog
        open={!!ask}
        title={ask?.title ?? ""}
        label={ask?.label ?? ""}
        hint={ask?.hint}
        initial={ask?.initial ?? ""}
        submit="Continue"
        onClose={() => set({ ask: null })}
        onSubmit={async (value) => {
          if (!ask) return
          const t = ask.target
          if (ask.action === "env")
            lastEnv.set(`${t.kind.name}/${t.name}`, value)
          try {
            const plan = await planFor(t, ask.action, value)
            set({ ask: null })
            await runPlan(plan)
          } catch (e) {
            toast.error(String(e))
          }
        }}
      >
        {ask?.current && (
          <div className="kw-scroll max-h-48 rounded-lg border border-border bg-muted/50 px-3 py-2 font-mono text-xs">
            {ask.current.length ? (
              ask.current.map((l) => <div key={l}>{l}</div>)
            ) : (
              <span className="text-muted-foreground">(no env vars set)</span>
            )}
          </div>
        )}
      </InputDialog>
      <Dialog open={!!pods} onOpenChange={(o) => !o && set({ pods: null })}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Which pod of {pods?.target.name}?</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            {pods?.list.map((p) => (
              <button
                key={p.name}
                type="button"
                onClick={async () => {
                  const namespace = pods.target.namespace
                  set({ pods: null })
                  await runPlan(await api.planShell(p.name, namespace))
                }}
                className="flex justify-between rounded-lg px-3 py-2 text-left font-mono text-sm hover:bg-accent"
              >
                {p.name}{" "}
                <span
                  className={
                    p.status === "Running" ? "text-positive" : "text-warning"
                  }
                >
                  {p.status}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
