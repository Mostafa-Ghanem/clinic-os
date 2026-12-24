import type { Locale } from "@clinic-os/i18n"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button } from "@clinic-os/ui/controls"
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

export function useWorkDay(now: string) {
  const today = cairoDate(now)
  const [day, setDay] = useState(today)
  return { day, behind: day !== today, setDay, moveOn: () => setDay(today) }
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
