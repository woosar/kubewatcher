import { useEffect, useRef } from "react"

/**
 * Keyboard shortcuts. The app-wide ones live in App.tsx; a page adds its own with
 * `usePageKeys` (only the page on screen has a handler). Keys never fire while typing.
 */

type Handler = (e: KeyboardEvent) => boolean

let pageHandler: Handler | null = null
let filterInput: HTMLInputElement | null = null

export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable ||
      !!el.closest(".xterm"))
  )
}

/** The page's own keys; return true when a key was used. */
export function usePageKeys(handler: Handler) {
  const ref = useRef(handler)
  useEffect(() => {
    ref.current = handler
  })
  useEffect(() => {
    const h: Handler = (e) => ref.current(e)
    pageHandler = h
    return () => {
      if (pageHandler === h) pageHandler = null
    }
  }, [])
}

export function handlePageKey(e: KeyboardEvent): boolean {
  return pageHandler?.(e) ?? false
}

/** The filter field `/` jumps to. */
export function useFilterInput() {
  return (el: HTMLInputElement | null) => {
    if (el) filterInput = el
    else if (filterInput && !filterInput.isConnected) filterInput = null
  }
}

export function focusFilter(): boolean {
  if (!filterInput) return false
  filterInput.focus()
  filterInput.select()
  return true
}

/** j/k, arrows, page up/down, g/G over the visible rows; returns the new selection. */
export function stepSelection(
  e: KeyboardEvent,
  visible: number[],
  selected: number | null
): number | null | undefined {
  if (visible.length === 0) return undefined
  const at = selected == null ? -1 : visible.indexOf(selected)
  const go = (i: number) =>
    visible[Math.max(0, Math.min(visible.length - 1, i))]
  switch (e.key) {
    case "j":
    case "ArrowDown":
      return go(at + 1)
    case "k":
    case "ArrowUp":
      return go(at - 1)
    case "PageDown":
      return go(at + 15)
    case "PageUp":
      return go(at - 15)
    case "g":
    case "Home":
      return go(0)
    case "G":
    case "End":
      return go(visible.length - 1)
  }
  return undefined
}
