import {
  Check,
  Monitor,
  Moon,
  Palette as PaletteIcon,
  Sun,
  type LucideIcon,
} from "lucide-react"
import { useTranslation } from "react-i18next"

import { Button } from "@/components/ui/button"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { useTheme } from "@/components/theme-provider"
import {
  PALETTES,
  PALETTE_PREVIEWS,
  generatedTitle,
  isDarkOnly,
  type Palette,
} from "@/lib/themes"

/** The template's own palettes, which have translated names. */
type OwnPalette = "violet" | "jade" | "retro"
import { cn } from "@/lib/utils"

type Mode = "light" | "dark" | "system"

interface ModeOption {
  mode: Mode
  Icon: LucideIcon
}

const MODES: ModeOption[] = [
  { mode: "light", Icon: Sun },
  { mode: "dark", Icon: Moon },
  { mode: "system", Icon: Monitor },
]

/** The theme in miniature, in its own colors: nav pill, a bar, a warning bar, its swatches. */
function PalettePreviewArt({
  palette,
  mode,
}: {
  palette: Palette
  mode: "light" | "dark"
}) {
  const p = PALETTE_PREVIEWS[palette][mode]
  const pageStyle = {
    backgroundColor: p.page,
    backgroundImage: `radial-gradient(ellipse 90% 70% at 50% -20%, ${p.glow}, transparent 70%)`,
    borderColor: p.border,
  }
  const pillStyle = {
    borderRadius: p.radius,
    borderColor: p.border,
    background: p.nav,
  }
  const barStyle = {
    borderRadius: p.radius,
    borderColor: p.border,
    background: p.card,
  }
  const renderSwatch = (color: string) => (
    <span
      key={color}
      className="size-3"
      style={{
        background: color,
        borderRadius: p.radius,
        boxShadow: `0 0 0 1px ${p.border}`,
      }}
    />
  )

  return (
    <span
      aria-hidden="true"
      className="flex h-26 flex-col gap-1.5 overflow-hidden rounded-md border p-2.5"
      style={pageStyle}
    >
      <span className="flex gap-1 self-start border p-0.75" style={pillStyle}>
        <span
          className="h-1.5 w-5.5"
          style={{ background: p.accent, borderRadius: p.radius }}
        />
        <span
          className="h-1.5 w-4.5 opacity-60"
          style={{ background: p.muted, borderRadius: p.radius }}
        />
        <span
          className="h-1.5 w-5 opacity-60"
          style={{ background: p.muted, borderRadius: p.radius }}
        />
      </span>
      <span className="flex h-4 overflow-hidden border" style={barStyle}>
        <span className="w-2/3" style={{ background: p.accentFill }} />
      </span>
      <span className="flex h-4 overflow-hidden border" style={barStyle}>
        <span className="w-full" style={{ background: p.dangerFill }} />
      </span>
      <span className="mt-auto flex gap-1">{p.swatches.map(renderSwatch)}</span>
    </span>
  )
}

/**
 * The header's appearance button: a palette that opens a panel with the
 * themes as cards, each drawn in its own colors, and light / dark / system
 * below. Both choices are remembered by the ThemeProvider.
 */
export function ThemePicker() {
  const { t } = useTranslation()
  const { theme, setTheme, resolvedTheme, palette, setPalette } = useTheme()

  const renderPalette = (option: Palette) => {
    const isActive = option === palette
    const cardClassName = cn(
      "flex cursor-pointer flex-col gap-2 rounded-xl border p-1.5 pb-2.5 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/40",
      isActive
        ? "border-brand ring-1 ring-brand"
        : "border-card-border hover:border-card-hover-border"
    )

    return (
      <button
        key={option}
        type="button"
        aria-pressed={isActive}
        onClick={() => setPalette(option)}
        className={cardClassName}
      >
        <PalettePreviewArt palette={option} mode={resolvedTheme} />
        <span className="flex items-center justify-between gap-2 px-1">
          <span className="flex flex-col">
            <span className="text-sm font-semibold">
              {generatedTitle(option) ??
                t(`theme.palettes.${option as OwnPalette}.name`)}
            </span>
            <span className="text-xs text-muted-foreground">
              {generatedTitle(option)
                ? isDarkOnly(option)
                  ? t("theme.darkOnly")
                  : t("theme.lightAndDark")
                : t(`theme.palettes.${option as OwnPalette}.description`)}
            </span>
          </span>
          {isActive && (
            <span
              aria-hidden="true"
              className="flex size-5.5 shrink-0 items-center justify-center rounded-pill bg-brand text-background [&_svg]:size-3.5"
            >
              <Check strokeWidth={3} />
            </span>
          )}
        </span>
      </button>
    )
  }

  const renderMode = ({ mode, Icon }: ModeOption) => {
    const isActive = theme === mode

    return (
      <Button
        key={mode}
        size="sm"
        className="rounded-pill"
        variant={isActive ? "secondary" : "ghost"}
        aria-pressed={isActive}
        onClick={() => setTheme(mode)}
      >
        <Icon />
        {t(`theme.${mode}`)}
      </Button>
    )
  }

  return (
    <Popover>
      <div className="flex rounded-pill border border-nav-border bg-nav-bg p-1 shadow-nav backdrop-blur-md">
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t("theme.open")}
            title={t("theme.open")}
            className="flex size-8 cursor-pointer items-center justify-center rounded-pill text-foreground transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40 data-[state=open]:bg-secondary data-[state=open]:text-secondary-foreground [&_svg]:size-4"
          >
            <PaletteIcon aria-hidden="true" />
          </button>
        </PopoverTrigger>
      </div>

      <PopoverContent
        align="end"
        sideOffset={10}
        aria-label={t("theme.title")}
        className="flex w-[32rem] max-w-[calc(100vw-2rem)] flex-col gap-4 rounded-xl border border-card-border bg-popover p-4 text-popover-foreground"
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-heading text-base font-bold">
            {t("theme.title")}
          </h2>
          <span className="text-xs text-muted-foreground">
            {t("theme.savedHint")}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
            {t("theme.theme")}
          </span>
          <div className="grid max-h-[26rem] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3">
            {PALETTES.map(renderPalette)}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold tracking-widest text-muted-foreground uppercase">
            {t("theme.mode")}
          </span>
          <div
            role="group"
            aria-label={t("theme.mode")}
            className="grid grid-cols-3 gap-0.5 rounded-pill border border-card-border bg-card p-1"
          >
            {MODES.map(renderMode)}
          </div>
          <span className="text-xs text-muted-foreground">
            {t("theme.keyHint")}
          </span>
        </div>
      </PopoverContent>
    </Popover>
  )
}
