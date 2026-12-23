import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import {
  type Appointment,
  type AppointmentPatch,
  appointmentSlotsSchema,
  canReschedule,
} from "@clinic-os/shared/appointments"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useRef, useState } from "react"
import { ApiError, apiRequest, formatCairoTime } from "../../lib/client.ts"
import { isPlanningDate, patchAppointment } from "./doctor-day.tsx"
import arMessages from "./reschedule/ar.json" with { type: "json" }
import enMessages from "./reschedule/en.json" with { type: "json" }

export const rescheduleT = featureTranslator(arMessages, enMessages)
export type RescheduleKey = keyof typeof arMessages

export const NOTES_LIMIT = 500

export type ReschedulePatch = {
  readonly action: "reschedule"
  readonly startsAt: string
}
export type NotesPatch = {
  readonly action: "notes"
  readonly notes: string | null
}

// Empty or whitespace-only notes are sent as null, which clears them.
export function notesPatch(text: string): NotesPatch {
  const trimmed = text.trim()
  return { action: "notes", notes: trimmed === "" ? null : trimmed }
}

export function reschedulePatch(startsAt: string): ReschedulePatch {
  return { action: "reschedule", startsAt }
}

// Reschedule is offered only when the status allows it.
export function canOfferReschedule(
  appointment: Pick<Appointment, "status">,
): boolean {
  return canReschedule(appointment.status)
}

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

type SlotScope = {
  readonly date: string
  readonly branchId: string
  readonly providerId: string
  readonly serviceId: string
  readonly roomId: string | null
}

// The appointment's own room, branch, doctor and service are kept.
export function slotScopeFor(
  appointment: Pick<
    Appointment,
    "branchId" | "providerId" | "serviceId" | "roomId"
  >,
  date: string,
): SlotScope | null {
  if (!isPlanningDate(date)) return null
  return {
    date,
    branchId: appointment.branchId,
    providerId: appointment.providerId,
    serviceId: appointment.serviceId,
    roomId: appointment.roomId,
  }
}

function slotParams(scope: SlotScope): URLSearchParams {
  const params = new URLSearchParams({
    date: scope.date,
    branchId: scope.branchId,
    providerId: scope.providerId,
    serviceId: scope.serviceId,
  })
  if (scope.roomId !== null) params.set("roomId", scope.roomId)
  return params
}

export function getRescheduleSlots(
  clinicId: string,
  scope: SlotScope,
  signal?: AbortSignal,
) {
  return apiRequest(
    `${clinicPath(clinicId)}/appointment-slots?${slotParams(scope).toString()}`,
    appointmentSlotsSchema,
    { signal },
  )
}

export function rescheduleErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

type ActionProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointment: Appointment
}

function RescheduleForm({
  locale,
  clinicId,
  appointment,
  onDone,
}: ActionProps & { readonly onDone: () => void }) {
  const queryClient = useQueryClient()
  const [date, setDate] = useState(() => cairoDate(appointment.startsAt))
  const [startsAt, setStartsAt] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const inFlight = useRef(false)
  const t = (key: RescheduleKey) => rescheduleT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const scope = slotScopeFor(appointment, date)
  const slotsQuery = useQuery({
    queryKey: [
      "appointments",
      clinicId,
      "slots",
      date,
      appointment.branchId,
      appointment.providerId,
      appointment.serviceId,
      appointment.roomId,
    ],
    queryFn: ({ signal }) => {
      if (scope === null) throw new Error("No slot scope")
      return getRescheduleSlots(clinicId, scope, signal)
    },
    enabled: scope !== null,
  })
  const offered = slotsQuery.data?.data ?? []

  const move = useMutation({
    mutationFn: (variables: { readonly startsAt: string }) =>
      patchAppointment(
        clinicId,
        appointment.id,
        reschedulePatch(variables.startsAt),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "day"],
      })
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "slots"],
      })
      onDone()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        setConflict(true)
        setStartsAt(null)
        void queryClient.invalidateQueries({
          queryKey: ["appointments", clinicId, "slots"],
        })
      }
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (startsAt === null || inFlight.current) return
    if (!offered.some((slot) => slot.startsAt === startsAt)) return
    inFlight.current = true
    move.mutate({ startsAt })
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Input
        type="date"
        dir="ltr"
        label={t("newDate")}
        value={date}
        onChange={(event) => {
          setDate(event.target.value)
          setStartsAt(null)
        }}
      />
      {slotsQuery.isPending && scope !== null ? (
        <p role="status">{base("services.loading")}</p>
      ) : scope !== null && offered.length === 0 ? (
        <p role="status">{t("noSlots")}</p>
      ) : (
        <Select
          label={t("confirm")}
          chooseLabel={base("ui.choose")}
          options={offered.map((slot) => ({
            value: slot.startsAt,
            label: `${formatCairoTime(slot.startsAt, locale)}–${formatCairoTime(slot.endsAt, locale)}`,
          }))}
          value={startsAt ?? ""}
          onChange={(event) =>
            setStartsAt(event.target.value === "" ? null : event.target.value)
          }
        />
      )}
      {conflict ? (
        <p role="alert" className="text-sm text-red-700">
          {t("slotTaken")}
        </p>
      ) : null}
      {move.isError && !conflict ? (
        <p role="alert" className="text-sm text-red-700">
          {base(rescheduleErrorKey(move.error))}
        </p>
      ) : null}
      <Button type="submit" disabled={startsAt === null || move.isPending}>
        {t("confirm")}
      </Button>
    </form>
  )
}

export function RescheduleAction({
  locale,
  clinicId,
  appointment,
}: ActionProps) {
  const [open, setOpen] = useState(false)
  if (!canOfferReschedule(appointment)) return null
  const t = (key: RescheduleKey) => rescheduleT(locale, key)
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t("title")}
      description={t("title")}
      closeLabel={translate(locale, "ui.close")}
      trigger={<Button variant="secondary">{t("title")}</Button>}
    >
      <RescheduleForm
        locale={locale}
        clinicId={clinicId}
        appointment={appointment}
        onDone={() => setOpen(false)}
      />
    </Dialog>
  )
}

function NotesForm({
  locale,
  clinicId,
  appointment,
  onDone,
}: ActionProps & { readonly onDone: () => void }) {
  const queryClient = useQueryClient()
  const [text, setText] = useState(appointment.notes ?? "")
  const inFlight = useRef(false)
  const t = (key: RescheduleKey) => rescheduleT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const save = useMutation({
    mutationFn: (patch: AppointmentPatch) =>
      patchAppointment(clinicId, appointment.id, patch),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "day"],
      })
      void queryClient.invalidateQueries({
        queryKey: ["appointments", clinicId, "slots"],
      })
      onDone()
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current) return
    inFlight.current = true
    // The text stays in the form if the request fails.
    save.mutate(notesPatch(text))
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <label className="block space-y-1">
        <span className="text-sm font-medium">{t("notes")}</span>
        <textarea
          className="min-h-24 w-full rounded-md border border-slate-300 p-2 text-sm"
          maxLength={NOTES_LIMIT}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      {save.isError ? (
        <p role="alert" className="text-sm text-red-700">
          {base(rescheduleErrorKey(save.error))}
        </p>
      ) : null}
      <Button type="submit" disabled={save.isPending}>
        {base("services.save")}
      </Button>
    </form>
  )
}

export function NotesAction({ locale, clinicId, appointment }: ActionProps) {
  const [open, setOpen] = useState(false)
  const t = (key: RescheduleKey) => rescheduleT(locale, key)
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title={t("notes")}
      description={t("notes")}
      closeLabel={translate(locale, "ui.close")}
      trigger={<Button variant="secondary">{t("notes")}</Button>}
    >
      <NotesForm
        locale={locale}
        clinicId={clinicId}
        appointment={appointment}
        onDone={() => setOpen(false)}
      />
    </Dialog>
  )
}
