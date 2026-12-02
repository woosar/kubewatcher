import { useEffect, useRef } from "react"

import type { Table } from "@/lib/invocations"
import { cn } from "@/lib/utils"

/** A table with nothing in it (one object, so effects don't re-run on every render). */
export const EMPTY_TABLE: Table = { headers: [], rows: [] }

/** The selected row if it is still there, otherwise the first visible one. */
export function keepSelection(
  selected: number | null,
  table: Table,
  visible: number[]
): number | null {
  return selected != null && selected < table.rows.length
    ? selected
    : (visible[0] ?? null)
}

/** The visible rows of a table under a filter (every word must appear somewhere in the row). */
export function filterRows(table: Table, filter: string): number[] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  return table.rows
    .map((_, i) => i)
    .filter((i) =>
      words.every((w) => table.rows[i].some((c) => c.toLowerCase().includes(w)))
    )
}

/** Column values that read as a status, colored by what they say. */
export function statusTone(value: string): string | undefined {
  const v = value.toLowerCase()
  if (
    [
      "running",
      "true",
      "deployed",
      "ready",
      "succeeded",
      "completed",
      "bound",
      "active",
      "ok",
    ].includes(v)
  )
    return "text-positive"
  if (
    /crashloop|error|failed|false|evicted|imagepull|oomkilled|missing|unknown/.test(
      v
    )
  )
    return "text-destructive"
  if (
    /pending|containercreating|terminating|update available|progressing|checking/.test(
      v
    )
  )
    return "text-warning"
  return undefined
}

const STATUS_COLUMNS = new Set([
  "STATUS",
  "READY",
  "STATE",
  "SUSPENDED",
  "CURRENT",
])

export function DataTable({
  table,
  visible,
  selected,
  onSelect,
  onOpen,
  rowClassName,
  empty,
  columns,
}: {
  table: Table
  visible: number[]
  selected: number | null
  onSelect: (row: number) => void
  onOpen?: (row: number) => void
  rowClassName?: (row: string[]) => string | undefined
  empty?: string
  /** Indices of the columns to show (all by default). */
  columns?: number[]
}) {
  const body = useRef<HTMLTableSectionElement>(null)

  useEffect(() => {
    const index = selected == null ? -1 : visible.indexOf(selected)
    body.current?.children[index]?.scrollIntoView({ block: "nearest" })
  }, [selected, visible])

  const shown = columns ?? table.headers.map((_, i) => i)

  if (table.headers.length === 0 || visible.length === 0) {
    return (
      <div className="px-4 py-10 text-center text-sm text-muted-foreground">
        {empty ?? "Nothing here."}
      </div>
    )
  }

  return (
    <table className="kw-table w-full border-collapse text-[0.8125rem]">
      <thead>
        <tr>
          {shown.map((c) => (
            <th
              key={table.headers[c]}
              className="h-9 border-b border-border px-3.5 text-left text-xs font-semibold whitespace-nowrap text-muted-foreground"
            >
              {table.headers[c]}
            </th>
          ))}
        </tr>
      </thead>
      <tbody ref={body}>
        {visible.map((i) => {
          const row = table.rows[i]
          return (
            <tr
              key={i}
              data-selected={i === selected}
              onClick={() => onSelect(i)}
              onDoubleClick={() => onOpen?.(i)}
              className={cn(
                "cursor-default hover:bg-accent/60",
                rowClassName?.(row)
              )}
            >
              {shown.map((c) => {
                const value = row[c] ?? ""
                return (
                  <td
                    key={c}
                    className={cn(
                      "h-10 max-w-[28rem] truncate border-b border-border/60 px-3.5 whitespace-nowrap",
                      c === 0 && "font-semibold",
                      STATUS_COLUMNS.has(table.headers[c]) && statusTone(value)
                    )}
                    title={value}
                  >
                    {value}
                  </td>
                )
              })}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
