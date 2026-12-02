import { Columns3 } from "lucide-react"
import { useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { Table } from "@/lib/invocations"

/** Hidden until switched on: rarely set, and wide. */
const HIDDEN_BY_DEFAULT = ["NOMINATED NODE", "READINESS GATES"]

const storageKey = (key: string) => `kw.columns.${key}`

function load(key: string): string[] | null {
  try {
    const raw = localStorage.getItem(storageKey(key))
    return raw ? (JSON.parse(raw) as string[]) : null
  } catch {
    return null
  }
}

function save(key: string, hidden: string[]) {
  try {
    localStorage.setItem(storageKey(key), JSON.stringify(hidden))
  } catch {
    /* storage unavailable: the choice lasts until the app closes */
  }
}

/**
 * Which columns of a table show, remembered per table (`key`, e.g. the kind). The first
 * column (the name) always shows. Returns the indices to show and the picker for them.
 */
export function useColumns(key: string, table: Table) {
  const [choices, setChoices] = useState<Record<string, string[]>>({})
  const hidden = choices[key] ?? load(key) ?? HIDDEN_BY_DEFAULT
  const shown = useMemo(
    () =>
      table.headers
        .map((h, i) => ({ h, i }))
        .filter(({ h, i }) => i === 0 || !hidden.includes(h))
        .map(({ i }) => i),
    [table.headers, hidden]
  )
  const change = (next: string[]) => {
    save(key, next)
    setChoices((c) => ({ ...c, [key]: next }))
  }
  const picker = (
    <ColumnPicker headers={table.headers} hidden={hidden} onChange={change} />
  )
  return { shown, picker }
}

function ColumnPicker({
  headers,
  hidden,
  onChange,
}: {
  headers: string[]
  hidden: string[]
  onChange: (hidden: string[]) => void
}) {
  const count = headers.slice(1).filter((h) => hidden.includes(h)).length
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={headers.length < 2}
          title="Show or hide columns"
        >
          <Columns3 />
          Columns
          {count > 0 && (
            <span className="text-xs text-muted-foreground">−{count}</span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="kw-scroll max-h-[60vh] w-56">
        <DropdownMenuLabel>Columns</DropdownMenuLabel>
        {headers.slice(1).map((h) => (
          <DropdownMenuCheckboxItem
            key={h}
            checked={!hidden.includes(h)}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) =>
              onChange(on ? hidden.filter((x) => x !== h) : [...hidden, h])
            }
          >
            {h}
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onSelect={() => onChange(hidden.filter((h) => !headers.includes(h)))}
        >
          Show all
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChange(HIDDEN_BY_DEFAULT)}>
          Reset to default
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
