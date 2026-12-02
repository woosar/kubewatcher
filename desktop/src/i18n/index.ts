import i18n from "i18next"
import { initReactI18next } from "react-i18next"

import { de } from "./locales/de"
import { en } from "./locales/en"

/**
 * The languages the app speaks, primary first. Adding one means a file under
 * ./locales/ typed as `Translation`, an entry here and in `resources`, and
 * its name in LANGUAGE_NAMES.
 */
export const LANGUAGES = ["en", "de"] as const

export type Language = (typeof LANGUAGES)[number]

/** Each language in its own words, the way the picker lists it. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  de: "Deutsch",
}

const LANGUAGE_STORAGE_KEY = "language"

export const isLanguage = (
  value: string | null | undefined
): value is Language =>
  value !== null &&
  value !== undefined &&
  (LANGUAGES as readonly string[]).includes(value)

/** The stored choice, else the first system language we speak, else English. */
function detectLanguage(): Language {
  try {
    const stored = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    if (isLanguage(stored)) {
      return stored
    }
  } catch {
    // Storage can be unavailable; fall through to the system languages.
  }

  for (const tag of navigator.languages) {
    const base = tag.split("-")[0]
    if (isLanguage(base)) {
      return base
    }
  }

  return LANGUAGES[0]
}

/** Switches the language and remembers it for the next start. */
export function setLanguage(language: Language) {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    // Not remembered, but still switched.
  }
  void i18n.changeLanguage(language)
}

i18n.on("languageChanged", (language) => {
  document.documentElement.lang = language
})

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    de: { translation: de },
  },
  lng: detectLanguage(),
  fallbackLng: LANGUAGES[0],
  supportedLngs: LANGUAGES,
  // React already escapes what it renders.
  interpolation: { escapeValue: false },
})

export default i18n
