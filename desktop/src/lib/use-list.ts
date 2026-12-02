import { useCallback, useEffect, useRef, useState } from "react"

import type { Table } from "@/lib/invocations"
import { useStore } from "@/lib/store"

/** Live refresh interval, the same as the terminal UI's watch mode. */
export const LIVE_MS = 2000

/**
 * A list a page shows: loads now, again after every change, when `deps` change and every
 * 2 s while live. Results of an outdated request (old kind or namespace) are dropped.
 */
export function useList<T extends { table: Table }>(
  load: (auto: boolean) => Promise<T>,
  deps: unknown[]
) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const changed = useStore((s) => s.changed)
  const live = useStore((s) => s.live)
  const env = useStore((s) => s.env)
  const request = useRef(0)
  /** The request still running, 0 when none. */
  const busy = useRef(0)
  // Not before `start` connected (on Windows: to WSL), and again after a distro switch.
  const ready = env !== null && env.problem === null

  const key = JSON.stringify([...deps, ready, env?.distro])
  const reload = useCallback(
    async (auto = false, force = !auto) => {
      if (!ready) return
      // A live refresh never cuts off a read still running: through WSL a read can take
      // longer than LIVE_MS, and each refresh would drop the previous answer, so none landed.
      if (!force && busy.current !== 0) return
      const id = ++request.current
      busy.current = id
      if (!auto) setLoading(true)
      try {
        const result = await load(auto)
        if (id === request.current) {
          setData(result)
          setError(null)
        }
      } catch (e) {
        if (id === request.current) setError(String(e))
      } finally {
        if (busy.current === id) busy.current = 0
        if (id === request.current) setLoading(false)
      }
    },
    [key] // eslint-disable-line react-hooks/exhaustive-deps
  )

  // Started after the effect, so loading state is set outside of it.
  useEffect(() => {
    queueMicrotask(() => void reload())
  }, [reload])

  useEffect(() => {
    if (changed > 0) queueMicrotask(() => void reload(true, true))
  }, [changed]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => reload(true), LIVE_MS)
    return () => clearInterval(timer)
  }, [live, reload])

  return { data, error, loading, reload }
}
