/**
 * The themes the app can wear. Each one is a CSS file under
 * styles/themes/ that fills the shared tokens for light and dark, picked by
 * <html data-theme="…">. This registry is what the picker lists; adding a
 * theme means a new CSS file, its import in index.css and a new entry here.
 *
 * The inline script in index.html repeats the storage keys and
 * the default, so the right theme is set before the first paint.
 */
import {
  DARK_ONLY,
  GENERATED_PALETTES,
  GENERATED_PREVIEWS,
  GENERATED_TITLES,
} from "./themes.generated"

/** The template's own three, then the colorscheme ports generated from tools/themes/palettes.toml. */
export const PALETTES = [
  "violet",
  "jade",
  "retro",
  ...GENERATED_PALETTES,
] as const

/** The picker's name for a generated palette (the template's own are translated). */
export function generatedTitle(palette: string): string | undefined {
  return (GENERATED_TITLES as Record<string, string>)[palette]
}

/** Palettes without a light variant stay dark in every mode. */
export function isDarkOnly(palette: string): boolean {
  return DARK_ONLY.includes(palette)
}

export type Palette = (typeof PALETTES)[number]

export const DEFAULT_PALETTE: Palette = "violet"

export const PALETTE_STORAGE_KEY = "palette"

export const isPalette = (value: string | null): value is Palette =>
  value !== null && (PALETTES as readonly string[]).includes(value)

/**
 * A theme drawn in miniature for the picker. Its own colors, not the page's:
 * the page only ever has the current theme's variables.
 */
export interface PalettePreview {
  page: string
  glow: string
  card: string
  border: string
  nav: string
  accent: string
  accentFill: string
  muted: string
  danger: string
  dangerFill: string
  /** The colors that make the theme, as dots under the miniature. */
  swatches: readonly string[]
  /** Corner radius of the miniature's parts: round for Violet, cut for Jade. */
  radius: string
}

const OWN_PREVIEWS: Record<
  "violet" | "jade" | "retro",
  Record<"light" | "dark", PalettePreview>
> = {
  jade: {
    dark: {
      page: "#111c18",
      glow: "rgb(80 148 117 / 30%)",
      card: "rgb(35 55 43 / 30%)",
      border: "#23372b",
      nav: "rgb(21 34 29 / 75%)",
      accent: "#509475",
      accentFill: "rgb(80 148 117 / 32%)",
      muted: "#8e9677",
      danger: "#db9f9c",
      dangerFill: "rgb(219 159 156 / 14%)",
      swatches: ["#111c18", "#c1c497", "#509475", "#2dd5b7", "#db9f9c"],
      radius: "3px",
    },
    light: {
      page: "#f3f2de",
      glow: "rgb(80 148 117 / 20%)",
      card: "rgb(255 255 248 / 65%)",
      border: "rgb(35 55 43 / 16%)",
      nav: "rgb(255 255 248 / 70%)",
      accent: "#3e7a5e",
      accentFill: "rgb(80 148 117 / 24%)",
      muted: "#5a6b5f",
      danger: "#b5524c",
      dangerFill: "rgb(219 159 156 / 30%)",
      swatches: ["#f3f2de", "#1b2a23", "#3e7a5e", "#2dd5b7", "#b5524c"],
      radius: "3px",
    },
  },
  violet: {
    dark: {
      page: "oklch(0.17 0.012 280)",
      glow: "oklch(0.42 0.14 284 / 28%)",
      card: "oklch(1 0 0 / 3%)",
      border: "oklch(1 0 0 / 9%)",
      nav: "oklch(0.2 0.015 280 / 70%)",
      accent: "oklch(0.74 0.15 276)",
      accentFill: "oklch(0.74 0.15 276 / 20%)",
      muted: "oklch(0.72 0.02 280)",
      danger: "oklch(0.7 0.18 22)",
      dangerFill: "oklch(0.7 0.18 22 / 30%)",
      swatches: [
        "oklch(0.17 0.012 280)",
        "oklch(0.96 0.012 284)",
        "oklch(0.74 0.15 276)",
        "oklch(0.75 0.13 320)",
        "oklch(0.7 0.18 22)",
      ],
      radius: "9999px",
    },
    light: {
      page: "oklch(0.985 0.006 284)",
      glow: "oklch(0.82 0.11 284 / 35%)",
      card: "oklch(1 0 0 / 80%)",
      border: "oklch(0.3 0.06 280 / 10%)",
      nav: "oklch(1 0 0 / 70%)",
      accent: "oklch(0.52 0.21 276)",
      accentFill: "oklch(0.52 0.21 276 / 16%)",
      muted: "oklch(0.5 0.03 280)",
      danger: "oklch(0.56 0.22 25)",
      dangerFill: "oklch(0.56 0.22 25 / 14%)",
      swatches: [
        "oklch(0.985 0.006 284)",
        "oklch(0.21 0.03 280)",
        "oklch(0.52 0.21 276)",
        "oklch(0.7 0.14 320)",
        "oklch(0.56 0.22 25)",
      ],
      radius: "9999px",
    },
  },
  retro: {
    light: {
      page: "#c0c0c0",
      glow: "transparent",
      card: "#c0c0c0",
      border: "#808080",
      nav: "#c0c0c0",
      accent: "#000080",
      accentFill: "rgb(0 0 128 / 30%)",
      muted: "#808080",
      danger: "#a00000",
      dangerFill: "rgb(160 0 0 / 20%)",
      swatches: ["#c0c0c0", "#000000", "#000080", "#008080", "#ffffff"],
      radius: "0px",
    },
    dark: {
      page: "#000000",
      glow: "transparent",
      card: "#000000",
      border: "#ffffff",
      nav: "#000000",
      accent: "#00ffff",
      accentFill: "rgb(0 255 255 / 30%)",
      muted: "#c0c0c0",
      danger: "#ff8080",
      dangerFill: "rgb(255 128 128 / 25%)",
      swatches: ["#000000", "#ffffff", "#00ffff", "#ffff00", "#800080"],
      radius: "0px",
    },
  },
}

export const PALETTE_PREVIEWS: Record<
  Palette,
  Record<"light" | "dark", PalettePreview>
> = { ...OWN_PREVIEWS, ...GENERATED_PREVIEWS }
