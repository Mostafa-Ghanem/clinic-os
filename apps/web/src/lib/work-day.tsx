import type { Locale } from "@clinic-os/i18n"
import type { AppointmentStatus } from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button } from "@clinic-os/ui/controls"
import { type QueryKey, useQuery } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { noticeT } from "./stale-notice.tsx"

// Past midnight a clinic may still be working on yesterday's list.
export function followedDay(
  held: string,
  today: string,
  { busy, dialog }: { readonly busy: boolean; readonly dialog: boolean },
): string {
  return busy || dialog ? held : today
}

export function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10)
}

// Someone is still waiting or in the room.
export function someoneHere(
  rows: readonly { readonly status: AppointmentStatus }[],
): boolean {
  return rows.some(
    (row) => row.status === "arrived" || row.status === "in_room",
  )
}

export function useWorkDay(now: string) {
  const today = cairoDate(now)
  const [day, setDay] = useState(today)
  return { day, behind: day !== today, setDay, moveOn: () => setDay(today) }
}

// A screen opened after midnight, again or for the first time, starts on
// yesterday while someone there is still waiting. Read once for each mount, and
// true until that answer is in. Call it after useFollowToday, so it has the
// last word on the day.
export function useCarryOver<Rows extends readonly object[]>(
  work: ReturnType<typeof useWorkDay>,
  {
    enabled,
    queryKey,
    load,
    here,
  }: {
    readonly enabled: boolean
    // The screen's own key for a day, so what was read is what is then shown.
    readonly queryKey: (day: string) => QueryKey
    readonly load: (day: string, signal: AbortSignal) => Promise<Rows>
    readonly here: (rows: Rows) => boolean
  },
): boolean {
  const [yesterday] = useState(() => previousDay(work.day))
  const [settled, setSettled] = useState(false)
  // A server render has no effects to settle the check, so it does not wait.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  const check = useQuery({
    queryKey: queryKey(yesterday),
    queryFn: ({ signal }) => load(yesterday, signal),
    enabled: enabled && !settled,
  })
  const answered = enabled && check.isFetchedAfterMount
  const found = check.data !== undefined && here(check.data)
  const { setDay } = work
  useEffect(() => {
    if (settled || !answered) return
    if (found) setDay(yesterday)
    setSettled(true)
  }, [settled, answered, found, setDay, yesterday])
  return mounted && enabled && !settled
}

// Moves a screen to the new day by itself once nothing holds it.
export function useFollowToday(
  work: ReturnType<typeof useWorkDay>,
  now: string,
  busy: boolean,
) {
  const { day, setDay } = work
  // Runs on each tick of the clock, so a dialog closed since is noticed.
  useEffect(() => {
    const dialog = document.querySelector("[role=dialog]") !== null
    setDay(followedDay(day, cairoDate(now), { busy, dialog }))
  }, [day, setDay, busy, now])
}

export function NewDayNotice({
  locale,
  onShow,
}: {
  readonly locale: Locale
  readonly onShow: () => void
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn bg-warn-soft px-3 py-2 text-warn"
    >
      <span>{noticeT(locale, "newDay")}</span>
      <Button onClick={onShow}>{noticeT(locale, "showToday")}</Button>
    </div>
  )
}
