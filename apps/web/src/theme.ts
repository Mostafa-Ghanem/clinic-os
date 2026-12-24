const STORAGE_KEY = "clinic.theme"

export type Theme = "light" | "dark"

type ThemeStore = Pick<Storage, "getItem" | "setItem">

// Storage can be blocked by the browser; the theme then follows the device.
function browserStore(): ThemeStore | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

export function savedTheme(
  store: ThemeStore | null = browserStore(),
): Theme | null {
  try {
    const value = store?.getItem(STORAGE_KEY)
    return value === "light" || value === "dark" ? value : null
  } catch {
    return null
  }
}

export function saveTheme(
  theme: Theme,
  store: ThemeStore | null = browserStore(),
): void {
  try {
    store?.setItem(STORAGE_KEY, theme)
  } catch {
    // The choice then lasts until the next page load.
  }
}

export function initialTheme(
  saved: Theme | null,
  deviceIsDark: boolean,
): Theme {
  return saved ?? (deviceIsDark ? "dark" : "light")
}

export function applySavedTheme(): void {
  document.documentElement.dataset.theme = initialTheme(
    savedTheme(),
    window.matchMedia("(prefers-color-scheme: dark)").matches,
  )
}

export function toggleTheme(): void {
  const next: Theme =
    document.documentElement.dataset.theme === "dark" ? "light" : "dark"
  document.documentElement.dataset.theme = next
  saveTheme(next)
}
