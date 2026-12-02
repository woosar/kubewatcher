import { Languages } from "lucide-react"
import { useTranslation } from "react-i18next"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { LANGUAGES, LANGUAGE_NAMES, isLanguage, setLanguage } from "@/i18n"

/**
 * The header's language button: the current language's code in a pill that
 * opens a menu listing every language in its own words. The choice is
 * remembered (see i18n/index.ts).
 */
export function LanguagePicker() {
  const { t, i18n } = useTranslation()
  const current = i18n.resolvedLanguage ?? LANGUAGES[0]

  const handleChange = (value: string) => {
    if (isLanguage(value)) {
      setLanguage(value)
    }
  }

  return (
    <DropdownMenu>
      <div className="flex rounded-pill border border-nav-border bg-nav-bg p-1 shadow-nav backdrop-blur-md">
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={t("language.open")}
            title={t("language.open")}
            className="flex h-8 cursor-pointer items-center gap-1.5 rounded-pill px-2.5 text-xs font-semibold text-foreground uppercase transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/40 data-[state=open]:bg-secondary data-[state=open]:text-secondary-foreground [&_svg]:size-4"
          >
            <Languages aria-hidden="true" />
            {current}
          </button>
        </DropdownMenuTrigger>
      </div>

      <DropdownMenuContent align="end" sideOffset={10} className="min-w-44">
        <DropdownMenuLabel>{t("language.title")}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup value={current} onValueChange={handleChange}>
          {LANGUAGES.map((language) => (
            <DropdownMenuRadioItem key={language} value={language}>
              <span className="flex-1">{LANGUAGE_NAMES[language]}</span>
              <span className="text-xs text-muted-foreground uppercase">
                {language}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
