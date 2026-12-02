import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import "./i18n"
import App from "./App.tsx"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { DetachedApp } from "@/detached"
import { VIEW } from "@/lib/view"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider modeHotkey={null} defaultTheme="dark">
      {VIEW ? <DetachedApp view={VIEW} /> : <App />}
    </ThemeProvider>
  </StrictMode>
)
