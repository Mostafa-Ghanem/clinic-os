import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentBookingOptions,
  appointmentListSchema,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import {
  type WaitingRow,
  waitingSnapshotSchema,
} from "@clinic-os/shared/patient-records"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react"
import { ApiError, apiRequest } from "../../lib/client.ts"
import calendarAr from "./calendar/ar.json" with { type: "json" }
import calendarEn from "./calendar/en.json" with { type: "json" }
import { getAppointmentOptions, isPlanningDate } from "./doctor-day.tsx"
import arMessages from "./waiting-room/ar.json" with { type: "json" }
import enMessages from "./waiting-room/en.json" with { type: "json" }

const waitingT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)
export type WaitingKey = keyof typeof arMessages
export type CalendarKey = keyof typeof calendarAr

const NAME_PAGE_SIZE = 100
const MAX_NAME_PAGES = 50
const CLOSED_READY_STATE = 2

export type WaitingPhase =
  "connecting" | "live" | "reconnecting" | "revoked" | "invalid" | "closed"

export type WaitingMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type WaitingRoomPageProps = {
  readonly locale: Locale
  // Null means no signed-in staff session: nothing is requested or streamed.
  readonly membership: WaitingMembership | null
  readonly clinicId: string
  // UTC instant used as "now"; the default date is its Cairo calendar day.
  readonly now: string
}

export type WaitingRowView = {
  readonly position: number
  readonly bookingCode: string
  readonly status: WaitingRow["status"]
  // Null until the name request has answered for this booking code.
  readonly patientName: string | null
}

export function canViewWaitingRoom(role: Role): boolean {
  return hasPermission(role, "appointments:read")
}

// The first active branch by id, unless the chosen branch is still active.
export function activeBranchId(
  options: AppointmentBookingOptions["data"],
  chosen: string | null,
): string | null {
  if (chosen !== null && options.branches.some((b) => b.id === chosen)) {
    return chosen
  }
  const sorted = options.branches
    .map((b) => b.id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return sorted[0] ?? null
}

export function waitingStreamUrl(
  clinicId: string,
  branchId: string,
  date: string,
): string {
  const params = new URLSearchParams({ branchId, date })
  return `/v1/clinics/${encodeURIComponent(clinicId)}/waiting-room/stream?${params.toString()}`
}

export function parseWaitingSnapshot(
  data: unknown,
): readonly WaitingRow[] | null {
  if (typeof data !== "string") return null
  let raw: unknown
  try {
    raw = JSON.parse(data)
  } catch {
    return null
  }
  const parsed = waitingSnapshotSchema.safeParse(raw)
  return parsed.success ? parsed.data.data : null
}

// Joins queue rows with names by booking code; a missing name stays null.
export function rowsWithNames(
  rows: readonly WaitingRow[],
  names: ReadonlyMap<string, string>,
): WaitingRowView[] {
  return rows.map((row) => ({
    position: row.position,
    bookingCode: row.bookingCode,
    status: row.status,
    patientName: names.get(row.bookingCode) ?? null,
  }))
}

// Booking codes on the queue that have no name yet.
export function unknownCodes(
  rows: readonly WaitingRow[],
  names: ReadonlyMap<string, string>,
): string[] {
  return rows.map((row) => row.bookingCode).filter((code) => !names.has(code))
}

export type StreamEvents = {
  readonly onPhase: (phase: WaitingPhase, rows: readonly WaitingRow[]) => void
}

export type StreamSource = {
  readonly readyState: number
  onerror: ((event: Event) => void) | null
  addEventListener(
    type: string,
    listener: (event: MessageEvent<string>) => void,
  ): void
  close(): void
}

export type StreamSourceConstructor = new (url: string) => StreamSource

// Opens one stream. Events after close() are ignored, and close() is idempotent.
export function connectWaitingStream(
  url: string,
  events: StreamEvents,
  Source: StreamSourceConstructor = EventSource,
): { close: () => void } {
  const source = new Source(url)
  let open = true
  const emit = (phase: WaitingPhase, rows: readonly WaitingRow[] = []) => {
    if (open) events.onPhase(phase, rows)
  }
  const stop = () => {
    open = false
    source.close()
  }

  source.addEventListener("snapshot", (event) => {
    if (!open) return
    const rows = parseWaitingSnapshot(event.data)
    if (rows === null) {
      emit("invalid")
      stop()
      return
    }
    emit("live", rows)
  })
  source.addEventListener("revoked", () => {
    emit("revoked")
    stop()
  })
  source.onerror = () => {
    if (!open) return
    if (source.readyState === CLOSED_READY_STATE) {
      emit("closed")
      stop()
      return
    }
    emit("reconnecting")
  }

  return {
    close: () => {
      if (open) stop()
    },
  }
}

export function getBranchDayPage(
  clinicId: string,
  branchId: string | null,
  date: string,
  page: number,
  signal?: AbortSignal,
) {
  const params = new URLSearchParams({
    date,
    page: String(page),
    pageSize: String(NAME_PAGE_SIZE),
  })
  if (branchId !== null) params.set("branchId", branchId)
  return apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/appointments?${params.toString()}`,
    appointmentListSchema,
    { signal },
  )
}

async function loadDay(
  clinicId: string,
  branchId: string | null,
  date: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  const rows: Appointment[] = []
  for (let page = 1; page <= MAX_NAME_PAGES; page += 1) {
    const list = await getBranchDayPage(clinicId, branchId, date, page, signal)
    rows.push(...list.data)
    if (list.data.length === 0 || page * list.pageSize >= list.total) break
  }
  return rows
}

// Every appointment of the clinic's day, across branches and providers.
export function getClinicDay(
  clinicId: string,
  date: string,
  signal?: AbortSignal,
): Promise<Appointment[]> {
  return loadDay(clinicId, null, date, signal)
}

// Every page of the branch and day, so names join for all queue rows.
export async function loadDayNames(
  clinicId: string,
  branchId: string,
  date: string,
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const rows = await loadDay(clinicId, branchId, date, signal)
  return new Map(rows.map((row) => [row.bookingCode, row.patientName]))
}

export function waitingErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export type WaitingRoomViewProps = {
  readonly locale: Locale
  readonly phase: WaitingPhase
  readonly rows: readonly WaitingRowView[]
  readonly onRetry: () => void
  readonly controls: ReactNode
}

// Presentational: rows, connection state and the polite announcement.
export function WaitingRoomView({
  locale,
  phase,
  rows,
  onRetry,
  controls,
}: WaitingRoomViewProps) {
  const t = (key: WaitingKey) => waitingT(locale, key)
  const c = (key: CalendarKey) => calendarT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const phaseText =
    phase === "live"
      ? t("live")
      : phase === "reconnecting"
        ? t("reconnecting")
        : phase === "connecting"
          ? t("connecting")
          : phase === "revoked"
            ? base("errors.forbidden")
            : phase === "invalid"
              ? base("errors.internal")
              : t("disconnected")
  const canRetry = phase === "invalid" || phase === "closed"

  return (
    <div
      className="mx-auto max-w-3xl space-y-6 p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold text-slate-900">
        {t("waitingRoom")}
      </h1>

      {controls}

      <div
        role="status"
        aria-live="polite"
        className="flex flex-wrap gap-4 text-sm"
      >
        <span>{phaseText}</span>
        {phase === "live" ? (
          <span>
            {t("queueCount")}: <span dir="ltr">{rows.length}</span>
          </span>
        ) : null}
      </div>

      {canRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          {t("retry")}
        </Button>
      ) : null}

      {phase === "revoked" || phase === "invalid" ? null : rows.length === 0 ? (
        phase === "live" ? (
          <p role="status">{base("ui.noRows")}</p>
        ) : null
      ) : (
        <table className="old-rows w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th scope="col" className="py-2 text-start font-medium">
                {t("position")}
              </th>
              <th scope="col" className="py-2 text-start font-medium">
                {c("patient")}
              </th>
              <th scope="col" className="py-2 text-start font-medium">
                {t("code")}
              </th>
              <th scope="col" className="py-2 text-start font-medium">
                {c("status")}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.bookingCode} className="border-b border-slate-100">
                <td className="py-2" dir="ltr">
                  {row.position}
                </td>
                <td className="py-2">{row.patientName ?? ""}</td>
                <td className="py-2" dir="ltr">
                  {row.bookingCode}
                </td>
                <td className="py-2">{c(row.status)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

type LiveState = {
  readonly key: string
  readonly phase: WaitingPhase
  readonly rows: readonly WaitingRow[]
}

export function WaitingRoomPage({
  locale,
  membership,
  clinicId,
  now,
}: WaitingRoomPageProps) {
  const queryClient = useQueryClient()
  const access =
    membership !== null &&
    membership.clinicId === clinicId &&
    canViewWaitingRoom(membership.role)

  const [chosenBranch, setChosenBranch] = useState<string | null>(null)
  const [chosenDate, setChosenDate] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [live, setLive] = useState<LiveState | null>(null)
  const reloadedFor = useRef<LiveState | null>(null)

  const optionsQuery = useQuery({
    queryKey: ["appointments", clinicId, "options"],
    queryFn: ({ signal }) => getAppointmentOptions(clinicId, signal),
    enabled: access,
  })
  const options = optionsQuery.data?.data
  const branchId =
    options === undefined ? null : activeBranchId(options, chosenBranch)
  const date = chosenDate ?? cairoDate(now)
  const scopeValid = branchId !== null && isPlanningDate(date)
  const scopeKey = `${clinicId}|${branchId ?? ""}|${date}|${attempt}`

  useEffect(() => {
    if (!access || branchId === null || !isPlanningDate(date)) return
    const stream = connectWaitingStream(
      waitingStreamUrl(clinicId, branchId, date),
      {
        onPhase: (phase, rows) => setLive({ key: scopeKey, phase, rows }),
      },
    )
    return () => stream.close()
  }, [access, branchId, clinicId, date, scopeKey])

  const namesQuery = useQuery({
    queryKey: ["appointments", clinicId, "waiting-names", branchId, date],
    queryFn: ({ signal }) => {
      if (branchId === null) throw new Error("No branch")
      return loadDayNames(clinicId, branchId, date, signal)
    },
    enabled: access && scopeValid,
  })
  const names = useMemo(
    () => namesQuery.data ?? new Map<string, string>(),
    [namesQuery.data],
  )

  // A snapshot with an unknown code reloads the names once; rows never wait.
  const namesFetching = namesQuery.isFetching
  useEffect(() => {
    if (live === null || live.phase !== "live" || namesFetching) return
    if (unknownCodes(live.rows, names).length === 0) return
    if (reloadedFor.current === live) return
    reloadedFor.current = live
    void queryClient.invalidateQueries({
      queryKey: ["appointments", clinicId, "waiting-names", branchId, date],
    })
  }, [live, names, namesFetching, queryClient, clinicId, branchId, date])

  const current = access && live !== null && live.key === scopeKey ? live : null
  const phase: WaitingPhase = current?.phase ?? "connecting"
  const rows = current === null ? [] : rowsWithNames(current.rows, names)

  if (!access) {
    return (
      <WaitingRoomView
        locale={locale}
        phase="revoked"
        rows={[]}
        onRetry={() => undefined}
        controls={null}
      />
    )
  }

  const controls =
    options === undefined ? null : (
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label={calendarT(locale, "branch")}
          options={options.branches.map((b) => ({
            value: b.id,
            label: b.name,
          }))}
          value={branchId ?? ""}
          onChange={(event) => setChosenBranch(event.target.value)}
        />
        <Input
          type="date"
          dir="ltr"
          label={calendarT(locale, "date")}
          value={date}
          onChange={(event) => setChosenDate(event.target.value)}
        />
      </div>
    )

  return (
    <WaitingRoomView
      locale={locale}
      phase={phase}
      rows={rows}
      onRetry={() => setAttempt((n) => n + 1)}
      controls={controls}
    />
  )
}
