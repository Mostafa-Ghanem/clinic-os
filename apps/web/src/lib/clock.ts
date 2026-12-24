import { useEffect, useState } from "react"

export const CLOCK_MS = 30_000

// Also reads on return to the tab, where timers run late.
export function watchClock(tick: (now: string) => void): () => void {
  const read = () => tick(new Date().toISOString())
  const timer = setInterval(read, CLOCK_MS)
  const page = typeof document === "undefined" ? null : document
  page?.addEventListener("visibilitychange", read)
  return () => {
    clearInterval(timer)
    page?.removeEventListener("visibilitychange", read)
  }
}

// "Now" for waiting times, what can still be done, and which day is today.
export function useNow(): string {
  const [now, setNow] = useState(() => new Date().toISOString())
  useEffect(() => watchClock(setNow), [])
  return now
}
