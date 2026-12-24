import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type {
  Appointment,
  AppointmentBookingOptions,
  AppointmentStatus,
} from "@clinic-os/shared/appointments"
import { canReschedule } from "@clinic-os/shared/appointments"
import { Board, BoardCard, type BoardItem } from "@clinic-os/ui/board"
import { Button } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import { Dialog, Menu, type MenuItem, Toast } from "@clinic-os/ui/overlays"
import { EmptyState } from "@clinic-os/ui/states"
import { Tag } from "@clinic-os/ui/tag"
import { useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useEffect, useRef, useState } from "react"
import { ApiError, formatCairoTime } from "../../../lib/client.ts"
import { ReviewGuard } from "../../../lib/review-guard.tsx"
import { Code } from "../../../lib/text.tsx"
import { registerPendingSend } from "../../../lib/unsaved.ts"
import previsitAr from "../../previsit-desk/ar.json" with { type: "json" }
import previsitEn from "../../previsit-desk/en.json" with { type: "json" }
import { PrevisitLinkDialog } from "../../previsit-desk/link-dialog.tsx"
import { EndedLine } from "../../visits/ended.tsx"
import calendarAr from "../calendar/ar.json" with { type: "json" }
import calendarEn from "../calendar/en.json" with { type: "json" }
import { NotesDialog, RescheduleDialog, rescheduleT } from "../reschedule.tsx"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import { focusCard } from "./focus.ts"
import {
  BOARD_COLUMNS,
  type BoardColumnKey,
  columnOf,
  createMoveQueue,
  type Move,
  nextColumn,
  sendStatus,
  waitingMinutes,
} from "./moves.ts"

// From here a waiting card is marked as urgent.
const URGENT_WAIT_MINUTES = 30
// Beyond this the stored time says little, so no number is shown.
const LONG_WAIT_MINUTES = 720

const receptionT = featureTranslator(arMessages, enMessages)
const calendarT = featureTranslator(calendarAr, calendarEn)
const previsitT = featureTranslator(previsitAr, previsitEn)
type Key = keyof typeof arMessages

export type CardActionKey =
  "confirm" | "noShow" | "reschedule" | "previsit" | "notes" | "cancel"

// The rare actions of one card. statuses is what the server accepts now.
export function cardActions(
  status: AppointmentStatus,
  statuses: readonly AppointmentStatus[],
  // A pre-visit link exists only for a booked visit that has not started.
  upcoming = false,
): CardActionKey[] {
  const keys: CardActionKey[] = []
  if (statuses.includes("confirmed")) keys.push("confirm")
  if (canReschedule(status)) keys.push("reschedule")
  if (upcoming && canReschedule(status)) keys.push("previsit")
  keys.push("notes")
  if (statuses.includes("no_show")) keys.push("noShow")
  if (statuses.includes("cancelled")) keys.push("cancel")
  return keys
}

const ACTION_LABEL = {
  confirm: "confirmAction",
  noShow: "noShowAction",
  cancel: "cancelAction",
} as const

// The long code tells two patients apart, so it shows only when names collide.
export function namesSharedByPatients(
  appointments: readonly Pick<Appointment, "patientId" | "patientName">[],
): ReadonlySet<string> {
  const first = new Map<string, string>()
  const shared = new Set<string>()
  for (const { patientId, patientName } of appointments) {
    const other = first.get(patientName)
    if (other === undefined) first.set(patientName, patientId)
    else if (other !== patientId) shared.add(patientName)
  }
  return shared
}

export type CardExtra = {
  readonly tags?: ReactNode
  readonly action?: ReactNode
}

export type DayBoardProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly now: string
  readonly appointments: readonly Appointment[]
  readonly options: AppointmentBookingOptions["data"] | undefined
  readonly canWrite: boolean
  readonly canLinkPatient: boolean
  readonly statusesOf: (appointment: Appointment) => AppointmentStatus[]
  // Payment for a finished visit; the board itself knows nothing about money.
  readonly doneExtra?: ((appointment: Appointment) => CardExtra) | undefined
}

type Open = {
  readonly kind: "cancel" | "reschedule" | "previsit" | "notes" | "end"
  readonly appointment: Appointment
}

export function DayBoard({
  locale,
  clinicId,
  now,
  appointments,
  options,
  canWrite,
  canLinkPatient,
  statusesOf,
  doneExtra,
}: DayBoardProps) {
  const queryClient = useQueryClient()
  const t = (key: Key) => receptionT(locale, key)
  const c = (key: keyof typeof calendarAr) => calendarT(locale, key)
  const fill = (key: Key, values: Readonly<Record<string, string>>) =>
    Object.entries(values).reduce(
      (text, [name, value]) => text.replace(`{${name}}`, value),
      t(key),
    )

  // Where a card sits before the server has confirmed it.
  const [ahead, setAhead] = useState<ReadonlyMap<string, Move>>(new Map())
  const [waiting, setWaiting] = useState<Move | null>(null)
  const [dismissed, setDismissed] = useState<Move | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [failure, setFailure] = useState<{
    readonly name: string
    readonly key: TranslationKey
  } | null>(null)
  const [selected, setSelected] = useState<BoardColumnKey>("arrived")
  const [showClosed, setShowClosed] = useState(false)
  const [open, setOpen] = useState<Open | null>(null)
  const openNow = useRef(open)
  openNow.current = open

  const forget = (move: Move) =>
    setAhead((current) => {
      if (current.get(move.id) !== move) return current
      const next = new Map(current)
      next.delete(move.id)
      return next
    })
  const refresh = () => {
    // A cancelled or missed visit changes what a patient may be charged.
    void queryClient.invalidateQueries({
      queryKey: ["appointments", clinicId, "patient"],
    })
    return queryClient.invalidateQueries({
      queryKey: ["appointments", clinicId, "day"],
    })
  }

  const [queue] = useState(() =>
    createMoveQueue({
      send: (move, keepalive) => sendStatus(clinicId, move, keepalive),
      onWaiting: setWaiting,
      onSent: (move) => void refresh().then(() => forget(move)),
      onFailed: (move, error) => {
        forget(move)
        setFailure({
          name: move.name,
          key: error instanceof ApiError ? error.messageKey : "errors.internal",
        })
        void refresh()
      },
    }),
  )

  // Signing out sends the waiting step first, while the session still allows it.
  useEffect(() => registerPendingSend(() => queue.drain()), [queue])

  // Closing or hiding the page must not lose the waiting step.
  useEffect(() => {
    const leave = () => void queue.flush(true)
    const hidden = () => {
      if (document.visibilityState === "hidden") leave()
    }
    window.addEventListener("pagehide", leave)
    document.addEventListener("visibilitychange", hidden)
    return () => {
      window.removeEventListener("pagehide", leave)
      document.removeEventListener("visibilitychange", hidden)
      leave()
    }
  }, [queue])

  const statusOf = (appointment: Appointment) =>
    ahead.get(appointment.id)?.to ?? appointment.status

  function step(appointment: Appointment, to: AppointmentStatus) {
    const move = { id: appointment.id, name: appointment.patientName, to }
    setFailure(null)
    setNotice(null)
    setAhead((current) => new Map(current).set(appointment.id, move))
    queue.add(move)
  }

  function undo() {
    const move = queue.undo()
    if (move === null) return
    forget(move)
    setNotice(t("undone"))
  }

  function closeDialog(appointment: Appointment) {
    setOpen(null)
    focusCard(appointment.id)
  }

  // Anything else done to a card goes after the step that is still waiting.
  async function openDialog(kind: Open["kind"], appointment: Appointment) {
    await queue.flush()
    setOpen({ kind, appointment })
  }

  // The dialog stays, with its button off, until the server has answered. The
  // server records who did this; the board only asks first.
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set())
  // Refuses a second press before the button has been drawn as off.
  const inFlight = useRef(new Set<string>())

  async function finish(
    appointment: Appointment,
    to: "done" | "cancelled",
    done: Key,
  ) {
    const { id, patientName: name } = appointment
    if (inFlight.current.has(id)) return
    inFlight.current.add(id)
    setSending(new Set(inFlight.current))
    try {
      await queue.flush()
      await sendStatus(clinicId, { id, to }, false)
      setNotice(fill(done, { name }))
    } catch (error) {
      setFailure({
        name,
        key: error instanceof ApiError ? error.messageKey : "errors.internal",
      })
    }
    // Closed once the board behind shows the answer.
    await refresh()
    inFlight.current.delete(id)
    setSending(new Set(inFlight.current))
    // Staff may have closed it, and opened another, while waiting.
    if (openNow.current?.appointment.id === id) closeDialog(appointment)
  }

  function moveTo(id: string, to: string) {
    const appointment = appointments.find((row) => row.id === id)
    if (appointment === undefined) return
    const status = statusOf(appointment)
    const next = nextColumn(status)
    if (to === "done" && status === "in_room" && canWrite) {
      void openDialog("end", appointment)
      return
    }
    if (to === next) {
      step(appointment, next)
      return
    }
    if (to === "done") setNotice(t("endNeedsRoom"))
    else if (next === null) setNotice(t("finished"))
    else setNotice(fill("stepOnly", { column: c(next) }))
  }

  const nameOf = {
    provider: new Map(options?.providers.map((p) => [p.id, p.name])),
    service: new Map(
      options?.services.map((s) => [
        s.id,
        locale === "en" ? (s.nameEn ?? s.nameAr) : s.nameAr,
      ]),
    ),
  }

  function menuItems(appointment: Appointment): MenuItem[] {
    const status = statusOf(appointment)
    const upcoming = Date.parse(appointment.startsAt) > Date.parse(now)
    const statuses = statusesOf({ ...appointment, status })
    const items: MenuItem[] =
      status === "in_room"
        ? [
            {
              key: "end",
              label: t("endForDoctor"),
              onSelect: () => void openDialog("end", appointment),
            },
          ]
        : []
    const others: MenuItem[] = cardActions(status, statuses, upcoming).map(
      (key) => {
        if (key === "previsit") {
          return {
            key,
            label: previsitT(locale, "linkAction"),
            onSelect: () => void openDialog("previsit", appointment),
          }
        }
        if (key === "confirm" || key === "noShow") {
          const to = key === "confirm" ? "confirmed" : "no_show"
          return {
            key,
            label: t(ACTION_LABEL[key]),
            onSelect: () => {
              step(appointment, to)
              // A no-show takes the card, and its menu, off the board.
              focusCard(appointment.id)
            },
          }
        }
        if (key === "reschedule" || key === "notes") {
          return {
            key,
            label: rescheduleT(locale, key === "notes" ? "notes" : "title"),
            onSelect: () => void openDialog(key, appointment),
          }
        }
        return {
          key,
          label: t(ACTION_LABEL[key]),
          danger: true,
          onSelect: () => void openDialog("cancel", appointment),
        }
      },
    )
    return [...items, ...others]
  }

  const sharedNames = namesSharedByPatients(appointments)

  function patientName(appointment: Appointment) {
    return canLinkPatient ? (
      <a
        // A resting underline would cut through the dots under Arabic letters.
        className="inline-flex min-h-11 items-center decoration-field underline-offset-8 hover:underline"
        href={`/reception/patients/${appointment.patientId}`}
      >
        {appointment.patientName}
      </a>
    ) : (
      appointment.patientName
    )
  }

  function facts(appointment: Appointment) {
    return (
      <>
        <span className="text-base font-semibold text-ink">
          <Code>{formatCairoTime(appointment.startsAt, locale)}</Code>
        </span>
        {" · "}
        {nameOf.service.get(appointment.serviceId) ?? t("noServiceName")}
        {" · "}
        {nameOf.provider.get(appointment.providerId) ?? "—"}
        {sharedNames.has(appointment.patientName) ? (
          <>
            {" · "}
            <Code>{appointment.bookingCode}</Code>
          </>
        ) : null}
      </>
    )
  }

  function card(appointment: Appointment, column: BoardColumnKey): BoardItem {
    const status = statusOf(appointment)
    const next = canWrite ? nextColumn(status) : null
    const extra = column === "done" ? doneExtra?.(appointment) : undefined
    const isWaiting = waiting?.id === appointment.id
    const tags: ReactNode[] = []
    const waited = waitingMinutes(appointment, now)
    if (status === "confirmed") {
      tags.push(<Tag key="confirmed">{t("confirmedTag")}</Tag>)
    }
    const waits = column === "arrived" && appointment.status === "arrived"
    const urgent = waits && waited >= URGENT_WAIT_MINUTES
    if (waits) {
      tags.push(
        <Tag key="waits" tone={urgent ? "urgent" : "waiting"}>
          {urgent ? <Icon name="waiting" /> : null}
          {waited > LONG_WAIT_MINUTES
            ? t("waitsLong")
            : waited < 60
              ? fill("waits", { minutes: String(waited) })
              : fill("waitsHours", {
                  hours: String(Math.floor(waited / 60)),
                  minutes: String(waited % 60),
                })}
        </Tag>,
      )
    }
    if (appointment.source === "walk_in") {
      tags.push(<Tag key="walkIn">{t("walkInTag")}</Tag>)
    }
    const nextButton =
      next === null ? null : (
        <Button
          variant={next === "in_room" ? "tonal" : "secondary"}
          onClick={() => step(appointment, next)}
        >
          {next === "arrived" ? t("arrivedAction") : c("enterRoom")}
        </Button>
      )
    // Ending a visit for the doctor always asks first.
    const endButton =
      canWrite && status === "in_room" ? (
        <Button
          variant="secondary"
          onClick={() => void openDialog("end", appointment)}
        >
          {t("endForDoctor")}
        </Button>
      ) : null
    const action =
      nextButton === null &&
      endButton === null &&
      !isWaiting &&
      extra?.action === undefined ? undefined : (
        <div className="grid gap-2">
          {nextButton}
          {endButton}
          {extra?.action}
          {isWaiting ? (
            <Button variant="ghost" onClick={undo}>
              {t("undo")}
            </Button>
          ) : null}
        </div>
      )
    return {
      id: appointment.id,
      column,
      // A card in the room can be moved to done, which asks first.
      next: canWrite && status === "in_room" ? "done" : next,
      name: appointment.patientName,
      urgent,
      content: (
        <BoardCard
          title={patientName(appointment)}
          facts={facts(appointment)}
          tags={
            tags.length === 0 && extra?.tags === undefined ? undefined : (
              <>
                {tags}
                {extra?.tags}
              </>
            )
          }
          note={
            column === "done" ? (
              <EndedLine
                locale={locale}
                clinicId={clinicId}
                appointmentId={appointment.id}
              />
            ) : (
              (appointment.notes ?? undefined)
            )
          }
          menu={
            canWrite ? (
              <Menu
                direction={direction(locale)}
                trigger={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("more")}: ${appointment.patientName}`}
                  >
                    <Icon name="more" />
                  </Button>
                }
                items={menuItems(appointment)}
              />
            ) : undefined
          }
          action={action}
        />
      ),
    }
  }

  const items: BoardItem[] = []
  const closed: Appointment[] = []
  for (const appointment of appointments) {
    const column = columnOf(statusOf(appointment))
    if (column === null) closed.push(appointment)
    else items.push(card(appointment, column))
  }

  const EMPTY: Readonly<Record<BoardColumnKey, Key>> = {
    booked: "emptyBooked",
    arrived: "emptyArrived",
    in_room: "emptyRoom",
    done: "emptyDone",
  }

  const waitingText = (move: Move) => {
    if (move.to === "confirmed") {
      return fill("confirmedMove", { name: move.name })
    }
    if (move.to === "no_show") return fill("noShowMove", { name: move.name })
    const column = columnOf(move.to)
    return fill("moved", {
      name: move.name,
      column: column === null ? "" : c(column),
    })
  }

  return (
    <div className="space-y-3">
      {failure === null ? null : (
        <p
          role="alert"
          className="rounded-lg bg-danger-soft px-4 py-3 font-semibold text-danger"
        >
          {fill("notSaved", { name: failure.name })}{" "}
          {translate(locale, failure.key)}
        </p>
      )}
      <p
        role="status"
        className={
          notice === null ? "sr-only" : "rounded-lg bg-pri-soft px-4 py-2"
        }
      >
        {notice}
      </p>

      <Board
        label={t("board")}
        direction={direction(locale)}
        selected={selected}
        onSelect={(column) => setSelected(column as BoardColumnKey)}
        onMove={moveTo}
        labels={{
          help: t("cardHelp"),
          move: (name) => fill("move", { name }),
          picked: (name, column) => fill("picked", { name, column }),
          dropped: t("dropped"),
        }}
        columns={BOARD_COLUMNS.map((key) => ({
          key,
          label: c(key),
          empty: <EmptyState title={t(EMPTY[key])} />,
        }))}
        items={items}
      />

      {closed.length === 0 ? null : (
        <section className="space-y-2">
          <Button
            variant="secondary"
            aria-expanded={showClosed}
            onClick={() => setShowClosed((shown) => !shown)}
          >
            {fill(showClosed ? "closedHide" : "closedShow", {
              count: String(closed.length),
            })}
          </Button>
          {showClosed ? (
            <ul className="space-y-2">
              {closed.map((appointment) => (
                <li
                  key={appointment.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2"
                >
                  <div>
                    <p className="font-semibold">{patientName(appointment)}</p>
                    <p className="text-sm text-muted">{facts(appointment)}</p>
                  </div>
                  <Tag>{c(statusOf(appointment))}</Tag>
                  {canWrite ? (
                    <Button
                      variant="ghost"
                      onClick={() => void openDialog("notes", appointment)}
                    >
                      {rescheduleT(locale, "notes")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      )}

      <Toast
        key={waiting === null ? "idle" : `${waiting.id}:${waiting.to}`}
        open={waiting !== null && waiting !== dismissed}
        // Closing the message does not cancel the step; only "undo" does.
        onOpenChange={() => setDismissed(waiting)}
        title={waiting === null ? "" : waitingText(waiting)}
        closeLabel={translate(locale, "ui.close")}
        viewportLabel={t("toasts")}
        direction={direction(locale)}
        durationMs={600_000}
        action={{ label: t("undo"), onAction: undo }}
      />

      {open?.kind === "end" ? (
        <Dialog
          open
          onOpenChange={() => closeDialog(open.appointment)}
          title={fill("endTitle", { name: open.appointment.patientName })}
          description={fill("endText", {
            name: open.appointment.patientName,
            doctor: nameOf.provider.get(open.appointment.providerId) ?? "—",
          })}
          closeLabel={t("endNo")}
          focusClose
        >
          <ReviewGuard className="contents">
            <Button
              variant="danger"
              disabled={sending.has(open.appointment.id)}
              onClick={() => void finish(open.appointment, "done", "ended")}
            >
              {t("endYes")}
            </Button>
          </ReviewGuard>
        </Dialog>
      ) : null}

      {open?.kind === "cancel" ? (
        <Dialog
          open
          onOpenChange={() => closeDialog(open.appointment)}
          title={t("cancelTitle")}
          description={`${open.appointment.patientName} · ${formatCairoTime(open.appointment.startsAt, locale)} · ${t("cancelWarning")}`}
          closeLabel={t("cancelNo")}
          focusClose
        >
          <ReviewGuard className="contents">
            <Button
              variant="danger"
              disabled={sending.has(open.appointment.id)}
              onClick={() =>
                void finish(open.appointment, "cancelled", "cancelled")
              }
            >
              {t("cancelYes")}
            </Button>
          </ReviewGuard>
        </Dialog>
      ) : null}
      {open?.kind === "reschedule" ? (
        <RescheduleDialog
          locale={locale}
          clinicId={clinicId}
          appointment={open.appointment}
          open
          onOpenChange={() => closeDialog(open.appointment)}
        />
      ) : null}
      {open?.kind === "previsit" ? (
        <PrevisitLinkDialog
          locale={locale}
          clinicId={clinicId}
          appointment={open.appointment}
          onClose={() => closeDialog(open.appointment)}
        />
      ) : null}
      {open?.kind === "notes" ? (
        <NotesDialog
          locale={locale}
          clinicId={clinicId}
          appointment={open.appointment}
          open
          onOpenChange={() => closeDialog(open.appointment)}
        />
      ) : null}
    </div>
  )
}
