import { useState, type ReactNode } from "react"

import { cn } from "@/lib/utils"

const MIN = 380

function load(key: string, fallback: number) {
  try {
    const n = Number(localStorage.getItem(`kw.width.${key}`))
    return n >= MIN ? n : fallback
  } catch {
    return fallback
  }
}

/** A side panel whose width is dragged at its left edge and remembered per `id`. */
export function ResizableAside({
  id,
  label,
  className,
  children,
}: {
  id: string
  label: string
  className?: string
  children: ReactNode
}) {
  const [width, setWidth] = useState(() =>
    load(id, Math.round(Math.min(640, Math.max(416, window.innerWidth * 0.32))))
  )
  const [dragging, setDragging] = useState(false)

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const start = width
    let last = start
    setDragging(true)
    const move = (ev: PointerEvent) => {
      const max = Math.max(MIN, window.innerWidth * 0.7)
      last = Math.round(
        Math.min(max, Math.max(MIN, start + startX - ev.clientX))
      )
      setWidth(last)
    }
    const up = () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
      setDragging(false)
      try {
        localStorage.setItem(`kw.width.${id}`, String(last))
      } catch {
        /* not remembered */
      }
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
  }

  return (
    <aside
      aria-label={label}
      style={{ width }}
      className={cn(
        "relative flex shrink-0 flex-col border-l border-border bg-sidebar/70",
        dragging && "select-none",
        className
      )}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${label.toLowerCase()}`}
        onPointerDown={startDrag}
        onDoubleClick={() => {
          setWidth(MIN + 160)
          try {
            localStorage.removeItem(`kw.width.${id}`)
          } catch {
            /* nothing to forget */
          }
        }}
        className={cn(
          "absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize transition-colors hover:bg-brand/40",
          dragging && "bg-brand/50"
        )}
      />
      {children}
    </aside>
  )
}
