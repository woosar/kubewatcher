import type { CSSProperties } from "react"
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { Toaster as Sonner, type ToasterProps } from "sonner"

import { useTheme } from "@/components/theme-provider"

/*
 * shadcn's sonner.tsx, rewritten: upstream reads the theme from `next-themes`,
 * which this project does not use, so `useTheme` comes from our own theme
 * provider. Colors are the toast tokens of the current theme (styles/themes/),
 * handed to sonner through its CSS variables (`richColors` makes it use the
 * per-type ones) — sonner's own stylesheet is unlayered and would win against
 * Tailwind classes, its variables do not.
 *
 * Sizes are in rem, not sonner's fixed pixels, so toasts follow the root font
 * size like the rest of the interface.
 */
function Toaster({ ...props }: ToasterProps) {
  const { theme } = useTheme()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      richColors
      closeButton
      offset="1.5rem"
      gap={12}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={
        {
          fontFamily: "var(--font-sans)",
          "--width": "24rem",
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--toast-success-bg)",
          "--success-border": "var(--toast-success-border)",
          "--success-text": "var(--toast-success-text)",
          "--info-bg": "var(--toast-info-bg)",
          "--info-border": "var(--toast-info-border)",
          "--info-text": "var(--toast-info-text)",
          "--warning-bg": "var(--toast-warning-bg)",
          "--warning-border": "var(--toast-warning-border)",
          "--warning-text": "var(--toast-warning-text)",
          "--error-bg": "var(--toast-error-bg)",
          "--error-border": "var(--toast-error-border)",
          "--error-text": "var(--toast-error-text)",
          "--border-radius": "var(--radius-xl)",
        } as CSSProperties
      }
      toastOptions={{
        style: {
          backdropFilter: "blur(12px)",
          boxShadow: "var(--toast-shadow)",
          fontSize: "0.875rem",
          lineHeight: "1.4",
          padding: "1rem 1.125rem",
          gap: "0.75rem",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
