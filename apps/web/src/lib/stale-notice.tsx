import { featureTranslator, type Locale } from "@clinic-os/i18n"
import { Button } from "@clinic-os/ui/controls"
import { ApiError } from "./client.ts"
import ar from "./notices/ar.json" with { type: "json" }
import en from "./notices/en.json" with { type: "json" }

// A refused read is not a stale one: the screen must be taken away.
export function accessLost(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403
}

export const noticeT = featureTranslator(ar, en)

// Shown above what is already on screen when refreshing it failed. The screen
// stays, so nothing typed into it is lost.
export function StaleNotice({
  locale,
  onRetry,
}: {
  readonly locale: Locale
  readonly onRetry: () => void
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warn bg-warn-soft px-3 py-2 text-warn"
    >
      <span>{noticeT(locale, "stale")}</span>
      <Button variant="secondary" onClick={onRetry}>
        {noticeT(locale, "retry")}
      </Button>
    </div>
  )
}
