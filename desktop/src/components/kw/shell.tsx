import {
  ArrowLeftRight,
  BookOpen,
  Boxes,
  Check,
  ChevronsUpDown,
  GitBranch,
  History,
  Lock,
  Search,
  Server,
  Settings,
  Ship,
  Wrench,
} from "lucide-react"
import type { ComponentType } from "react"

import { ThemePicker } from "@/components/theme-picker"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Kbd } from "@/components/ui/kbd"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api } from "@/lib/invocations"
import {
  refreshStatus,
  set,
  setNamespace,
  switchContext,
  useStore,
  type Page,
} from "@/lib/store"
import { cn } from "@/lib/utils"

interface NavItem {
  page: Page
  label: string
  icon: ComponentType<{ className?: string }>
  keyHint: string
}

const CLUSTER: NavItem[] = [
  { page: "workloads", label: "Workloads", icon: Boxes, keyHint: "2" },
  { page: "helm", label: "Helm", icon: Ship, keyHint: "3" },
  { page: "gitops", label: "GitOps", icon: GitBranch, keyHint: "4" },
]
const YOU: NavItem[] = [
  { page: "history", label: "History", icon: History, keyHint: "6" },
  { page: "learn", label: "Learn", icon: BookOpen, keyHint: "7" },
]
const BOTTOM: NavItem[] = [
  { page: "clusters", label: "Clusters", icon: Server, keyHint: "1" },
  { page: "setup", label: "Setup", icon: Wrench, keyHint: "5" },
  { page: "settings", label: "Settings", icon: Settings, keyHint: "," },
]

export const PAGE_TITLES: Record<Page, string> = {
  clusters: "Clusters",
  workloads: "Workloads",
  helm: "Helm releases",
  gitops: "GitOps",
  setup: "Setup",
  history: "History",
  learn: "Learn",
  settings: "Settings",
}

function NavLink({ item }: { item: NavItem }) {
  const page = useStore((s) => s.page)
  const locked = useStore((s) => s.locked)
  const failing = useStore((s) => s.health.failing.length)
  const dimmed = locked && item.page !== "setup" && item.page !== "settings"
  const Icon = item.icon
  return (
    <button
      type="button"
      disabled={dimmed}
      onClick={() => set({ page: item.page })}
      className={cn(
        "flex h-9 items-center gap-2.5 rounded-pill px-2.5 text-left text-sm font-medium transition-colors",
        page === item.page
          ? "bg-nav-active text-nav-active-foreground"
          : "text-foreground/85 hover:bg-accent",
        dimmed && "pointer-events-none opacity-40"
      )}
    >
      <Icon className="size-[1.1rem]" />
      <span className="flex-1">{item.label}</span>
      {dimmed && <Lock className="size-3.5" />}
      {item.page === "gitops" && failing > 0 && (
        <span className="rounded-pill bg-destructive/20 px-1.5 text-[0.6875rem] font-semibold text-destructive">
          {failing}
        </span>
      )}
      <span className="font-mono text-[0.6875rem] text-muted-foreground">
        {item.keyHint}
      </span>
    </button>
  )
}

export function Sidebar() {
  const context = useStore((s) => s.currentContext)
  const contexts = useStore((s) => s.contexts)
  const env = useStore((s) => s.env)
  const where =
    env?.mode === "wsl"
      ? `WSL · ${env.distro || "default"}`
      : env?.mode === "macos"
        ? "macOS"
        : "Linux"
  return (
    <nav
      aria-label="Main"
      className="flex w-[15.5rem] shrink-0 flex-col gap-1.5 border-r border-nav-border bg-nav-bg px-3 py-4"
    >
      <div className="flex items-center gap-2.5 px-2 pb-3">
        <img
          src="/favicon.svg"
          alt=""
          aria-hidden="true"
          className="size-7 rounded-lg drop-shadow-logo"
        />
        <span className="font-heading text-[0.95rem] font-bold">
          kubewatcher
        </span>
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-xl border border-card-border bg-card px-3 py-2.5 text-left hover:border-card-hover-border"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-2 rounded-full",
                context ? "bg-positive" : "bg-muted-foreground"
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-semibold">
                {context || "no context"}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {where}
              </span>
            </span>
            <ChevronsUpDown className="size-4 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-[15rem]">
          <DropdownMenuLabel>Switch cluster</DropdownMenuLabel>
          {contexts.length === 0 && (
            <DropdownMenuItem disabled>No contexts found</DropdownMenuItem>
          )}
          {contexts.map((name) => (
            <DropdownMenuItem
              key={name}
              onSelect={() => {
                if (name !== context) void switchContext(name)
              }}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-2 shrink-0 rounded-full",
                  name === context ? "bg-positive" : "bg-transparent"
                )}
              />
              <span className="truncate">{name}</span>
              {name === context && <Check className="ml-auto size-4" />}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => set({ page: "clusters" })}>
            Manage clusters…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="mt-3 flex flex-col gap-0.5">
        <span className="px-2.5 pb-1.5 text-[0.6875rem] font-semibold tracking-widest text-muted-foreground uppercase">
          Cluster
        </span>
        {CLUSTER.map((item) => (
          <NavLink key={item.page} item={item} />
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-0.5">
        <span className="px-2.5 pb-1.5 text-[0.6875rem] font-semibold tracking-widest text-muted-foreground uppercase">
          You
        </span>
        {YOU.map((item) => (
          <NavLink key={item.page} item={item} />
        ))}
      </div>
      <div className="flex-1" />
      <div className="flex flex-col gap-0.5">
        {BOTTOM.map((item) => (
          <NavLink key={item.page} item={item} />
        ))}
      </div>
    </nav>
  )
}

const ALL = "__all__"

/** The namespace scope: one namespace or all of them. */
export function NamespacePicker() {
  const namespace = useStore((s) => s.namespace)
  const namespaces = useStore((s) => s.namespaces)
  return (
    <Select
      value={namespace ?? ALL}
      onValueChange={(v) => setNamespace(v === ALL ? null : v)}
    >
      <SelectTrigger className="h-8 w-[13rem]" aria-label="Namespace">
        <span className="text-muted-foreground">Namespace</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All namespaces</SelectItem>
        {namespaces.map((ns) => (
          <SelectItem key={ns} value={ns}>
            {ns}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

function Forwards() {
  const forwards = useStore((s) => s.forwards)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" title="Port-forwards (P)">
          <ArrowLeftRight /> {forwards.length}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[30rem]">
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold">Port-forwards</span>
          {forwards.length === 0 && (
            <span className="text-sm text-muted-foreground">
              None running. Start one from a pod, deployment or service.
            </span>
          )}
          {forwards.map((f) => (
            <div key={f.id} className="flex items-center gap-2">
              <span className="flex-1 truncate font-mono text-[0.8125rem]">
                {f.label}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  await api.stopForward(f.id)
                  void refreshStatus()
                }}
              >
                Stop
              </Button>
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** The bar on top of every page: title, page controls, what needs attention, live refresh. */
export function TopBar({ children }: { children?: React.ReactNode }) {
  const page = useStore((s) => s.page)
  const context = useStore((s) => s.currentContext)
  const health = useStore((s) => s.health)
  const experiment = useStore((s) => s.experiment)
  const live = useStore((s) => s.live)
  const list = (names: string[]) =>
    names.length > 3
      ? `${names.slice(0, 3).join(", ")} +${names.length - 3}`
      : names.join(", ")
  return (
    <header className="flex h-[3.75rem] shrink-0 items-center gap-3 border-b border-header-border bg-header-bg px-7">
      <div className="flex flex-col">
        <span className="text-xs text-muted-foreground">
          {context || "kubewatcher"}
        </span>
        <span className="font-heading text-[1.06rem] leading-tight font-bold">
          {PAGE_TITLES[page]}
        </span>
      </div>
      <div className="ml-4 flex items-center gap-2">{children}</div>
      <div className="flex-1" />
      {health.failing.length > 0 && (
        <button
          type="button"
          onClick={() => set({ page: "gitops" })}
          className="max-w-[16rem] truncate rounded-pill bg-destructive/15 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-destructive"
          title={health.failing.join(", ")}
        >
          failing: {list(health.failing)}
        </button>
      )}
      {health.suspended.length > 0 && (
        <button
          type="button"
          onClick={() => set({ page: "gitops" })}
          className="max-w-[16rem] truncate rounded-pill bg-warning/15 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-warning"
          title={health.suspended.join(", ")}
        >
          paused: {list(health.suspended)}
        </button>
      )}
      {experiment && (
        <button
          type="button"
          onClick={() => set({ page: "gitops" })}
          className="max-w-[16rem] truncate rounded-pill bg-chart-3/15 px-2.5 py-0.5 text-xs font-medium whitespace-nowrap text-chart-3"
        >
          experiment: {experiment.label}
        </button>
      )}
      <span className="h-6 w-px bg-border" />
      <Button
        variant="outline"
        size="sm"
        onClick={() => set({ live: !live })}
        title="Refresh every 2 s (w)"
      >
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full",
            live ? "bg-positive" : "bg-muted-foreground"
          )}
        />
        {live ? "Live" : "Paused"}
      </Button>
      <Forwards />
      <Button
        variant="outline"
        size="sm"
        className="w-[17rem] justify-between"
        onClick={() => set({ paletteOpen: true })}
      >
        <span className="flex items-center gap-2 text-muted-foreground">
          <Search /> Search, jump, or run…
        </span>
        <Kbd>Ctrl K</Kbd>
      </Button>
      <ThemePicker />
    </header>
  )
}
