import "i18next"

import type { en } from "./locales/en"

// Makes `t()` check its keys against the English translation at compile time.
declare module "i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation"
    resources: { translation: typeof en }
  }
}
