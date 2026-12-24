/// <reference types="vite/client" />

import type { Locale } from "@clinic-os/i18n"
import { direction } from "@clinic-os/i18n"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "@tanstack/react-router"
import { createRoot } from "react-dom/client"
import { savedLocale } from "./locale.ts"
import { makeRouter } from "./router.tsx"
import "./styles.css"
import { applySavedTheme } from "./theme.ts"

const locale: Locale = savedLocale()
document.documentElement.lang = locale
document.documentElement.dir = direction(locale)
applySavedTheme()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
    },
  },
})
const router = makeRouter(locale)
const rootElement = document.getElementById("root")

if (rootElement === null) {
  throw new Error("Missing root element")
}

createRoot(rootElement).render(
  <QueryClientProvider client={queryClient}>
    <RouterProvider router={router} />
  </QueryClientProvider>,
)
