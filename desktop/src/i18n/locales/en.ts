/**
 * English, the primary language: every key exists here first, and its shape
 * is the type every other language has to match (see `Translation`).
 */
export const en = {
  app: {
    tagline: "kubectl · helm · flux",
  },
  language: {
    open: "Language",
    title: "Language",
  },
  theme: {
    open: "Appearance",
    title: "Appearance",
    savedHint: "Saved on this device",
    theme: "Theme",
    mode: "Mode",
    light: "Light",
    dark: "Dark",
    system: "System",
    keyHint: "Light and dark follow this setting.",
    darkOnly: "Dark only",
    lightAndDark: "Light and dark",
    palettes: {
      violet: { name: "Violet", description: "Glass and glow" },
      jade: { name: "Jade", description: "Green-black and cream" },
      retro: { name: "Retro", description: "Silver, navy, bevels" },
    },
  },
}

/** The shape every translation must have: English's keys, any strings. */
export type Translation = DeepStrings<typeof en>

type DeepStrings<T> = {
  [K in keyof T]: T[K] extends string ? string : DeepStrings<T[K]>
}
