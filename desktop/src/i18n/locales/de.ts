import type { Translation } from "./en"

/** German. Typed against English, so a missing or extra key fails the build. */
export const de: Translation = {
  app: {
    tagline: "kubectl · helm · flux",
  },
  language: {
    open: "Sprache",
    title: "Sprache",
  },
  theme: {
    open: "Darstellung",
    title: "Darstellung",
    savedHint: "Auf diesem Gerät gespeichert",
    theme: "Design",
    mode: "Modus",
    light: "Hell",
    dark: "Dunkel",
    system: "System",
    keyHint: "Hell und dunkel folgen dieser Einstellung.",
    darkOnly: "Nur dunkel",
    lightAndDark: "Hell und dunkel",
    palettes: {
      violet: { name: "Violett", description: "Glas und Leuchten" },
      jade: { name: "Jade", description: "Grünschwarz und Creme" },
      retro: { name: "Retro", description: "Silber, Marineblau, Kanten" },
    },
  },
}
