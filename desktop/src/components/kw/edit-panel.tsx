import { Plus, X } from "lucide-react"
import { useEffect, useState } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { api, type ContainerSpec, type WorkloadSpec } from "@/lib/invocations"
import { runPlan } from "@/lib/store"
import { cn } from "@/lib/utils"
import type { Target } from "@/lib/view"

/**
 * Editing in general: a form for what changes most (one patch), or the whole YAML (replaces
 * the object). Either way the confirm dialog lists exactly what changes before it runs.
 */
export function EditPanel({ target }: { target: Target }) {
  const hasForm = target.kind.restart
  const [mode, setMode] = useState<"form" | "yaml">(hasForm ? "form" : "yaml")
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {hasForm && (
        <div className="flex gap-1 px-5 pt-3">
          {(["form", "yaml"] as const).map((m) => (
            <Button
              key={m}
              size="xs"
              variant={mode === m ? "secondary" : "ghost"}
              onClick={() => setMode(m)}
            >
              {m === "form" ? "Form" : "YAML"}
            </Button>
          ))}
        </div>
      )}
      {mode === "form" ? (
        <FormEditor target={target} />
      ) : (
        <YamlEditor target={target} />
      )}
    </div>
  )
}

function Field({
  label,
  children,
  className,
}: {
  label: string
  children: React.ReactNode
  className?: string
}) {
  return (
    <label className={cn("flex flex-col gap-1", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

const POLICIES = ["Always", "IfNotPresent", "Never"]

function FormEditor({ target }: { target: Target }) {
  const [loaded, setLoaded] = useState<{
    before: WorkloadSpec
    after: WorkloadSpec
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const { name: kind } = target.kind
  const { name, namespace } = target

  useEffect(() => {
    let alive = true
    api
      .workloadSpec(kind, name, namespace)
      .then((spec) => {
        if (!alive) return
        setError(null)
        setLoaded({ before: spec, after: structuredClone(spec) })
      })
      .catch((e) => alive && setError(String(e)))
    return () => {
      alive = false
    }
  }, [kind, name, namespace, reload])

  if (error)
    return (
      <pre className="px-5 py-4 font-mono text-sm whitespace-pre-wrap text-destructive">
        {error}
      </pre>
    )
  if (!loaded)
    return (
      <div className="px-5 py-4 text-sm text-muted-foreground">loading…</div>
    )

  const { before, after } = loaded
  const dirty = JSON.stringify(before) !== JSON.stringify(after)
  const update = (change: (spec: WorkloadSpec) => void) => {
    const next = structuredClone(after)
    change(next)
    setLoaded({ before, after: next })
  }
  const container = (i: number, change: (c: ContainerSpec) => void) =>
    update((s) => change(s.containers[i]))

  const review = async () => {
    try {
      const plan = await api.planWorkloadPatch(
        kind,
        name,
        namespace,
        before,
        after
      )
      if (await runPlan(plan)) setReload((n) => n + 1)
    } catch (e) {
      toast.error(String(e))
    }
  }

  return (
    <>
      <div className="kw-scroll flex min-h-0 flex-1 flex-col gap-5 px-5 py-4 text-[0.8125rem]">
        {after.replicas != null && (
          <Field label="Replicas" className="w-32">
            <Input
              type="number"
              min={0}
              value={after.replicas}
              onChange={(e) =>
                update((s) => {
                  s.replicas = Math.max(0, Number(e.target.value) || 0)
                })
              }
              className="font-mono"
            />
          </Field>
        )}
        {after.containers.map((c, i) => (
          <section
            key={c.name}
            className="flex flex-col gap-3 rounded-xl border border-card-border bg-card p-4"
          >
            <h3 className="font-heading text-sm font-semibold">{c.name}</h3>
            <Field label="Image">
              <Input
                value={c.image}
                onChange={(e) =>
                  container(i, (x) => {
                    x.image = e.target.value
                  })
                }
                className="font-mono"
                spellCheck={false}
              />
            </Field>
            <Field label="Pull policy" className="w-48">
              <Select
                value={c.pullPolicy || undefined}
                onValueChange={(v) =>
                  container(i, (x) => {
                    x.pullPolicy = v
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="(default)" />
                </SelectTrigger>
                <SelectContent>
                  {POLICIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              {(["requests", "limits"] as const).map((which) =>
                (["cpu", "memory"] as const).map((what) => (
                  <Field key={`${which}.${what}`} label={`${which} · ${what}`}>
                    <Input
                      value={c[which][what]}
                      placeholder={what === "cpu" ? "e.g. 250m" : "e.g. 256Mi"}
                      onChange={(e) =>
                        container(i, (x) => {
                          x[which][what] = e.target.value
                        })
                      }
                      className="font-mono"
                    />
                  </Field>
                ))
              )}
            </div>
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">Environment</span>
              {c.env.map((v, j) => (
                <div key={j} className="flex items-center gap-2">
                  <Input
                    value={v.name}
                    placeholder="NAME"
                    onChange={(e) =>
                      container(i, (x) => {
                        x.env[j].name = e.target.value
                      })
                    }
                    className="w-[40%] font-mono"
                    spellCheck={false}
                  />
                  {v.value == null ? (
                    <span
                      className="flex-1 truncate text-xs text-muted-foreground"
                      title="Comes from elsewhere; edit it in YAML"
                    >
                      from {v.from}
                    </span>
                  ) : (
                    <Input
                      value={v.value}
                      placeholder="value"
                      onChange={(e) =>
                        container(i, (x) => {
                          x.env[j].value = e.target.value
                        })
                      }
                      className="flex-1 font-mono"
                      spellCheck={false}
                    />
                  )}
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={`Remove ${v.name}`}
                    onClick={() =>
                      container(i, (x) => {
                        x.env.splice(j, 1)
                      })
                    }
                  >
                    <X />
                  </Button>
                </div>
              ))}
              <Button
                size="xs"
                variant="ghost"
                className="self-start"
                onClick={() =>
                  container(i, (x) => {
                    x.env.push({ name: "", value: "", from: null, raw: null })
                  })
                }
              >
                <Plus /> Add variable
              </Button>
            </div>
          </section>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-border px-5 py-3">
        <span className="flex-1 text-xs text-muted-foreground">
          {dirty ? "Unsaved changes" : "One patch with everything you change"}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!dirty}
          onClick={() => setLoaded({ before, after: structuredClone(before) })}
        >
          Reset
        </Button>
        <Button size="sm" disabled={!dirty} onClick={review}>
          Review changes
        </Button>
      </div>
    </>
  )
}

function YamlEditor({ target }: { target: Target }) {
  const [loaded, setLoaded] = useState<{
    original: string
    text: string
  } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const { name: kind } = target.kind
  const { name, namespace } = target

  useEffect(() => {
    let alive = true
    api
      .editYaml(kind, name, namespace)
      .then((text) => {
        if (!alive) return
        setError(null)
        setLoaded({ original: text, text })
      })
      .catch((e) => alive && setError(String(e)))
    return () => {
      alive = false
    }
  }, [kind, name, namespace, reload])

  if (error)
    return (
      <pre className="px-5 py-4 font-mono text-sm whitespace-pre-wrap text-destructive">
        {error}
      </pre>
    )
  if (!loaded)
    return (
      <div className="px-5 py-4 text-sm text-muted-foreground">loading…</div>
    )

  const dirty = loaded.text !== loaded.original
  const review = async () => {
    try {
      const plan = await api.planReplaceYaml(
        kind,
        name,
        loaded.original,
        loaded.text
      )
      if (await runPlan(plan)) setReload((n) => n + 1)
    } catch (e) {
      toast.error(String(e))
    }
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 px-5 py-3">
        <Textarea
          value={loaded.text}
          spellCheck={false}
          aria-label="YAML"
          onChange={(e) => setLoaded({ ...loaded, text: e.target.value })}
          onKeyDown={(e) => {
            // Tab indents (two spaces) instead of leaving the editor.
            if (e.key !== "Tab" || e.shiftKey) return
            e.preventDefault()
            const el = e.currentTarget
            const { selectionStart: a, selectionEnd: b } = el
            const text = loaded.text.slice(0, a) + "  " + loaded.text.slice(b)
            setLoaded({ ...loaded, text })
            requestAnimationFrame(() => el.setSelectionRange(a + 2, a + 2))
          }}
          className="kw-scroll min-h-0 flex-1 resize-none font-mono text-[0.8125rem] leading-relaxed whitespace-pre"
        />
      </div>
      <div className="flex items-center gap-2 border-t border-border px-5 py-3">
        <span className="flex-1 text-xs text-muted-foreground">
          {dirty
            ? "Unsaved changes"
            : "Replaces the object (kubectl replace), like kubectl edit"}
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!dirty}
          onClick={() => setLoaded({ ...loaded, text: loaded.original })}
        >
          Reset
        </Button>
        <Button size="sm" disabled={!dirty} onClick={review}>
          Review changes
        </Button>
      </div>
    </>
  )
}
