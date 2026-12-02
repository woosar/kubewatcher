import { useEffect, useState, type ReactNode } from "react"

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
import { set, useStore } from "@/lib/store"

/** The command a change runs, shown before it runs. */
export function CommandBlock({
  command,
  className,
}: {
  command: string
  className?: string
}) {
  return (
    <div
      className={
        "rounded-lg border border-border bg-muted/60 px-3 py-2.5 font-mono text-[0.8125rem] leading-relaxed break-all text-brand " +
        (className ?? "")
      }
    >
      <span className="text-muted-foreground select-none">$ </span>
      {command}
    </div>
  )
}

/** Every change asks here first: the question and the exact command; y runs, e edits, n cancels. */
export function ConfirmDialog() {
  const request = useStore((s) => s.confirm)

  const answer = (value: "run" | "edit" | false) => {
    request?.resolve(value)
    set({ confirm: null })
  }

  useEffect(() => {
    if (!request) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "y" || e.key === "Enter") answer("run")
      else if (e.key === "e") answer("edit")
      else if (e.key === "n") answer(false)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  })

  // A question may carry what changes after a blank line (a list or a diff).
  const full = request?.plan.confirm ?? ""
  const split = full.indexOf("\n\n")
  const question = split >= 0 ? full.slice(0, split) : full
  const details = split >= 0 ? full.slice(split + 2) : ""
  const [headline, ...rest] = question.split("? ")
  return (
    <Dialog open={!!request} onOpenChange={(open) => !open && answer(false)}>
      <DialogContent className="sm:max-w-[44rem]">
        <DialogHeader>
          <DialogTitle className="text-lg">
            {rest.length ? `${headline}?` : headline}
          </DialogTitle>
          {rest.length > 0 && (
            <DialogDescription className="leading-relaxed">
              {rest.join("? ")}
            </DialogDescription>
          )}
        </DialogHeader>
        {details && (
          <pre className="kw-scroll max-h-[22rem] rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap">
            {details.split("\n").map((line, i) => (
              <div
                key={i}
                className={
                  line.startsWith("+")
                    ? "text-positive"
                    : line.startsWith("-")
                      ? "text-destructive"
                      : undefined
                }
              >
                {line || " "}
              </div>
            ))}
          </pre>
        )}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold">This runs</span>
          <CommandBlock command={request?.plan.command ?? ""} />
          <span className="text-xs text-muted-foreground">
            and is written to History.
          </span>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => answer(false)}>
            Cancel <Kbd>n</Kbd>
          </Button>
          <Button variant="outline" onClick={() => answer("edit")}>
            Edit in console <Kbd>e</Kbd>
          </Button>
          <Button onClick={() => answer("run")}>
            Run it <Kbd>y</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** A dialog asking for one value (replicas, ports, a revision, a folder). */
export function InputDialog({
  open,
  title,
  description,
  label,
  hint,
  initial,
  submit,
  children,
  onSubmit,
  onClose,
}: {
  open: boolean
  title: string
  description?: string
  label: string
  hint?: string
  initial: string
  submit: string
  children?: ReactNode
  onSubmit: (value: string) => void
  onClose: () => void
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-[36rem]">
        <InputForm
          key={`${title}|${initial}|${open}`}
          {...{
            title,
            description,
            label,
            hint,
            initial,
            submit,
            children,
            onSubmit,
            onClose,
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function InputForm({
  title,
  description,
  label,
  hint,
  initial,
  submit,
  children,
  onSubmit,
  onClose,
}: {
  title: string
  description?: string
  label: string
  hint?: string
  initial: string
  submit: string
  children?: ReactNode
  onSubmit: (value: string) => void
  onClose: () => void
}) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <DialogHeader>
        <DialogTitle className="text-lg">{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>
      {children}
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(e) => {
          e.preventDefault()
          onSubmit(value)
        }}
      >
        <Label htmlFor="kw-input">{label}</Label>
        <Input
          id="kw-input"
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="font-mono"
        />
        {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
        <DialogFooter className="mt-3">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">{submit}</Button>
        </DialogFooter>
      </form>
    </>
  )
}
