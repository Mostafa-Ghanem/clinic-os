import type { Locale } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import { Choice } from "@clinic-os/ui/choice"
import { Button } from "@clinic-os/ui/controls"
import type { IconName } from "@clinic-os/ui/icons"
import { EmptyState, ErrorState, Loading } from "@clinic-os/ui/states"
import { Timeline, type TimelineItem } from "@clinic-os/ui/timeline"
import { useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import { formatCairoDate, formatCairoTime } from "../../lib/client.ts"
import type { PatientShell } from "../patients/file.tsx"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import { EntryDetail, entryTitle } from "./entry.tsx"
import { HISTORY_KINDS, type HistoryKind, mergeHistory } from "./model.ts"
import { type HistoryEntry, useHistorySources } from "./sources.ts"

const historyT = featureTranslator(arMessages, enMessages)
export type HistoryKey = keyof typeof arMessages

const ICONS: Readonly<Record<HistoryKind, IconName>> = {
  visits: "visit",
  prescriptions: "prescription",
  files: "test",
  consents: "file",
  payments: "money",
}

export type PatientHistoryProps = {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
  // The visit being written beside this list, and its prescription, are not
  // repeated in it.
  readonly excludeVisitId?: string | undefined
}

// One list of everything on file, newest first, limited to what the role reads.
export function PatientHistory(props: PatientHistoryProps) {
  const { locale, excludeVisitId } = props
  const t = (key: HistoryKey) => historyT(locale, key)
  const history = useHistorySources(props)
  const [filter, setFilter] = useState<"all" | HistoryKind>("all")

  if (history.kinds.length === 0) return null

  const merged = mergeHistory<HistoryEntry>(history.pages)
  const entries = merged.entries.filter(
    (entry) =>
      !(entry.kind === "visits" && entry.visit.id === excludeVisitId) &&
      !(entry.kind === "prescriptions" && entry.visitId === excludeVisitId) &&
      (filter === "all" || entry.kind === filter),
  )
  const items: TimelineItem[] = entries.map((entry) => ({
    id: `${entry.kind}-${entry.id}`,
    icon: ICONS[entry.kind],
    title: entryTitle(locale, entry),
    kind: `${t(`one_${entry.kind}`)} · ${formatCairoTime(entry.at, locale)}`,
    date: formatCairoDate(entry.at, locale),
    detail: <EntryDetail {...props} entry={entry} />,
  }))

  return (
    <section aria-labelledby="history-title" className="min-w-0 space-y-3">
      <h2 id="history-title" className="text-xl font-semibold">
        {t("title")}
      </h2>
      {history.kinds.length < 2 ? null : (
        <Choice
          legend={t("filter")}
          hideLegend
          value={filter}
          onChange={(value) =>
            setFilter(HISTORY_KINDS.find((kind) => kind === value) ?? "all")
          }
          options={(["all", ...history.kinds] as const).map((kind) => ({
            value: kind,
            label: t(kind),
          }))}
        />
      )}
      {history.failed.length === 0 ? null : (
        <ErrorState
          title={t("missing")}
          detail={history.failed.map((kind) => t(kind)).join("، ")}
          retryLabel={t("retry")}
          onRetry={history.retry}
        />
      )}
      {history.loading ? (
        <Loading label={translate(locale, "services.loading")} />
      ) : items.length > 0 ? (
        <div className="pt-2">
          <Timeline label={t("title")} items={items} />
        </div>
      ) : history.failed.length > 0 ? null : (
        <EmptyState title={t(filter === "all" ? "empty" : "emptyKind")} />
      )}
      {!history.loading && merged.hasMore ? (
        <Button
          variant="secondary"
          disabled={history.loadingOlder}
          onClick={history.loadOlder}
        >
          {t("older")}
        </Button>
      ) : null}
    </section>
  )
}
