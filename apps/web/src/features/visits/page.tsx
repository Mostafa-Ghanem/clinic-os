import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { AppointmentBookingOptions } from "@clinic-os/shared/appointments"
import {
  type Diagnosis,
  type Visit,
  type VisitPatch,
  type Vitals,
  visitPatchSchema,
  visitViewFor,
} from "@clinic-os/shared/visits"
import { Button, Input, Select, TextArea } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useBlocker, useRouter } from "@tanstack/react-router"
import type { FormEvent, ReactNode } from "react"
import { useEffect, useRef, useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import {
  ApiError,
  formatCairoDateTime,
  formatCairoTime,
  formatCalendarDate,
  toAsciiDigits,
} from "../../lib/client.ts"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import { isLeaving, registerUnsaved } from "../../lib/unsaved.ts"
import { PrevisitAnswers } from "../patients/previsit.tsx"
import {
  getVisit,
  getVisitProviderOptions,
  type IcdCodeItem,
  listVisits,
  patchVisit,
  searchIcdCodes,
  VISITS_PAGE_SIZE,
} from "./api.ts"
import {
  appointmentForVisit,
  getPatientToday,
  patientTodayKey,
  startVisit,
  VisitAppointment,
} from "./appointment.tsx"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const visitT = featureTranslator(arMessages, enMessages)
export type VisitKey = keyof typeof arMessages

export const AUTOSAVE_IDLE_MS = 2000

export type FullVisit = Extract<Visit, { view: "full" }>

export type SaveStatus = "saved" | "saving" | "unsaved" | "conflict"

export type VitalsDraft = {
  readonly bpSys: string
  readonly bpDia: string
  readonly pulse: string
  readonly tempC: string
  readonly spo2: string
  readonly weightKg: string
  readonly heightCm: string
}

export type VisitDraft = {
  readonly complaint: string
  readonly history: string
  readonly exam: string
  readonly plan: string
  readonly nextVisitDate: string
  readonly vitals: VitalsDraft
  readonly diagnoses: readonly Diagnosis[]
}

export type VisitAutosaveSnapshot = {
  readonly serverVisit: FullVisit
  readonly draft: VisitDraft
  readonly status: SaveStatus
  readonly errorKey: TranslationKey | null
  readonly validationError: boolean
  readonly inFlight: boolean
  readonly inConflict: boolean
  readonly conflictServerVisit: FullVisit | null
}

type ProviderOption = AppointmentBookingOptions["data"]["providers"][number]

const EMPTY_VITALS: Vitals = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
}

const VITAL_KEYS = [
  "bpSys",
  "bpDia",
  "pulse",
  "tempC",
  "spo2",
  "weightKg",
  "heightCm",
] as const

const TEXT_FIELDS = ["complaint", "history", "exam", "plan"] as const

export function visitsListKey(
  clinicId: string,
  patientId: string,
  page: number,
) {
  return ["visits", clinicId, patientId, "list", page] as const
}

export function visitDetailKey(
  clinicId: string,
  patientId: string,
  visitId: string,
) {
  return ["visits", clinicId, patientId, "detail", visitId] as const
}

export function visitProviderOptionsKey(clinicId: string) {
  return ["appointments", clinicId, "options"] as const
}

export function visitViewForMembership(
  membership: StaffMembership | null,
  clinicId: string,
) {
  if (membership === null || membership.clinicId !== clinicId) {
    return null
  }
  return visitViewFor({ role: membership.role, active: true })
}

export function canStartVisit(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return visitViewForMembership(membership, clinicId) === "full"
}

export function canEditVisit(
  membership: StaffMembership | null,
  clinicId: string,
  visit: Visit,
  selfProviderId: string | null,
): boolean {
  if (visitViewForMembership(membership, clinicId) !== "full") {
    return false
  }
  if (membership?.role === "owner") {
    return true
  }
  if (membership?.role === "doctor") {
    return selfProviderId !== null && visit.providerId === selfProviderId
  }
  return false
}

export function resolveStartProviderId(input: {
  readonly role: StaffMembership["role"]
  readonly providers: readonly ProviderOption[]
  readonly appointmentProviderId?: string | null | undefined
  readonly selectedProviderId?: string | null | undefined
}): string | null {
  if (input.role === "doctor") {
    const self = input.providers.find((provider) => provider.isSelf)
    return self?.id ?? null
  }
  if (input.role === "owner") {
    if (
      input.appointmentProviderId !== undefined &&
      input.appointmentProviderId !== null &&
      input.providers.some((p) => p.id === input.appointmentProviderId)
    ) {
      return input.appointmentProviderId
    }
    if (
      input.selectedProviderId !== undefined &&
      input.selectedProviderId !== null &&
      input.providers.some((p) => p.id === input.selectedProviderId)
    ) {
      return input.selectedProviderId
    }
    return input.providers[0]?.id ?? null
  }
  return null
}

export function vitalsToDraft(vitals: Vitals): VitalsDraft {
  return {
    bpSys: vitals.bpSys === null ? "" : String(vitals.bpSys),
    bpDia: vitals.bpDia === null ? "" : String(vitals.bpDia),
    pulse: vitals.pulse === null ? "" : String(vitals.pulse),
    tempC: vitals.tempC ?? "",
    spo2: vitals.spo2 === null ? "" : String(vitals.spo2),
    weightKg: vitals.weightKg ?? "",
    heightCm: vitals.heightCm ?? "",
  }
}

export function draftFromVisit(visit: FullVisit): VisitDraft {
  return {
    complaint: visit.complaint ?? "",
    history: visit.history ?? "",
    exam: visit.exam ?? "",
    plan: visit.plan ?? "",
    nextVisitDate: visit.nextVisitDate ?? "",
    vitals: vitalsToDraft(visit.vitals),
    diagnoses: visit.diagnoses.map((item) => ({ ...item })),
  }
}

function normalizeNullableText(value: string): string | null {
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function parseNullableInt(
  raw: string,
):
  | { readonly ok: true; readonly value: number | null }
  | { readonly ok: false } {
  const trimmed = toAsciiDigits(raw.trim())
  if (trimmed === "") {
    return { ok: true, value: null }
  }
  if (!/^[0-9]+$/.test(trimmed)) {
    return { ok: false }
  }
  const num = Number(trimmed)
  if (!Number.isSafeInteger(num)) {
    return { ok: false }
  }
  return { ok: true, value: num }
}

function normalizeDecimalInput(raw: string): string | null {
  const normalized = toAsciiDigits(raw.trim()).replaceAll("\u066B", ".")
  return normalized.length === 0 ? null : normalized
}

function parseVitalsDraft(
  draft: VitalsDraft,
): { readonly ok: true; readonly value: Vitals } | { readonly ok: false } {
  const bpSys = parseNullableInt(draft.bpSys)
  const bpDia = parseNullableInt(draft.bpDia)
  const pulse = parseNullableInt(draft.pulse)
  const spo2 = parseNullableInt(draft.spo2)
  if (!bpSys.ok || !bpDia.ok || !pulse.ok || !spo2.ok) {
    return { ok: false }
  }
  return {
    ok: true,
    value: {
      bpSys: bpSys.value,
      bpDia: bpDia.value,
      pulse: pulse.value,
      tempC: normalizeDecimalInput(draft.tempC),
      spo2: spo2.value,
      weightKg: normalizeDecimalInput(draft.weightKg),
      heightCm: normalizeDecimalInput(draft.heightCm),
    },
  }
}

function intVitalEqual(raw: string, serverVal: number | null): boolean {
  const parsed = parseNullableInt(raw)
  return parsed.ok && parsed.value === serverVal
}

function decimalVitalEqual(raw: string, serverVal: string | null): boolean {
  const norm = normalizeDecimalInput(raw)
  if (norm === null) return serverVal === null
  if (serverVal === null) return false
  if (norm === serverVal) return true
  if (
    /^[0-9]+(?:\.[0-9]+)?$/.test(norm) &&
    /^[0-9]+(?:\.[0-9]+)?$/.test(serverVal)
  ) {
    return Number(norm) === Number(serverVal)
  }
  return false
}

function vitalsEqual(a: VitalsDraft, b: Vitals): boolean {
  return (
    intVitalEqual(a.bpSys, b.bpSys) &&
    intVitalEqual(a.bpDia, b.bpDia) &&
    intVitalEqual(a.pulse, b.pulse) &&
    intVitalEqual(a.spo2, b.spo2) &&
    decimalVitalEqual(a.tempC, b.tempC) &&
    decimalVitalEqual(a.weightKg, b.weightKg) &&
    decimalVitalEqual(a.heightCm, b.heightCm)
  )
}

function diagnosesEqual(
  a: readonly Diagnosis[],
  b: readonly Diagnosis[],
): boolean {
  if (a.length !== b.length) return false
  return a.every((item, index) => {
    const other = b[index]
    return (
      other !== undefined &&
      item.icd10Code === other.icd10Code &&
      item.text.trim() === other.text.trim() &&
      item.isPrimary === other.isPrimary
    )
  })
}

export function isFieldDirty(
  draft: VisitDraft,
  serverVisit: FullVisit,
  field: keyof VisitDraft,
): boolean {
  if (field === "vitals") {
    return !vitalsEqual(draft.vitals, serverVisit.vitals)
  }
  if (field === "diagnoses") {
    return !diagnosesEqual(draft.diagnoses, serverVisit.diagnoses)
  }
  if (field === "nextVisitDate") {
    return (
      normalizeNullableText(draft.nextVisitDate) !== serverVisit.nextVisitDate
    )
  }
  return normalizeNullableText(draft[field]) !== serverVisit[field]
}

export function hasDirtyFields(
  draft: VisitDraft,
  serverVisit: FullVisit,
): boolean {
  return (
    TEXT_FIELDS.some((field) => isFieldDirty(draft, serverVisit, field)) ||
    isFieldDirty(draft, serverVisit, "nextVisitDate") ||
    isFieldDirty(draft, serverVisit, "vitals") ||
    isFieldDirty(draft, serverVisit, "diagnoses")
  )
}

export function buildVisitPatch(
  draft: VisitDraft,
  serverVisit: FullVisit,
):
  | { readonly ok: true; readonly patch: VisitPatch | null }
  | { readonly ok: false } {
  const patch: Record<string, unknown> = {
    expectedVersion: serverVisit.version,
  }
  let changed = false

  for (const field of TEXT_FIELDS) {
    if (isFieldDirty(draft, serverVisit, field)) {
      patch[field] = normalizeNullableText(draft[field])
      changed = true
    }
  }
  if (isFieldDirty(draft, serverVisit, "nextVisitDate")) {
    patch.nextVisitDate = normalizeNullableText(draft.nextVisitDate)
    changed = true
  }
  if (isFieldDirty(draft, serverVisit, "vitals")) {
    const parsedVitals = parseVitalsDraft(draft.vitals)
    if (!parsedVitals.ok) {
      return { ok: false }
    }
    patch.vitals = parsedVitals.value
    changed = true
  }
  if (isFieldDirty(draft, serverVisit, "diagnoses")) {
    patch.diagnoses = draft.diagnoses.map((d) => ({
      icd10Code: d.icd10Code,
      text: d.text.trim(),
      isPrimary: d.isPrimary,
    }))
    changed = true
  }

  if (!changed) {
    return { ok: true, patch: null }
  }
  const validated = visitPatchSchema.safeParse(patch)
  if (!validated.success) {
    return { ok: false }
  }
  return { ok: true, patch: validated.data }
}

function reconcileDraftAfterPatch(
  draft: VisitDraft,
  sentPatch: VisitPatch,
  previousServerVisit: FullVisit,
  updatedVisit: FullVisit,
): VisitDraft {
  const next: {
    complaint: string
    history: string
    exam: string
    plan: string
    nextVisitDate: string
    vitals: VitalsDraft
    diagnoses: readonly Diagnosis[]
  } = {
    complaint: draft.complaint,
    history: draft.history,
    exam: draft.exam,
    plan: draft.plan,
    nextVisitDate: draft.nextVisitDate,
    vitals: draft.vitals,
    diagnoses: draft.diagnoses,
  }

  for (const field of TEXT_FIELDS) {
    if (sentPatch[field] !== undefined) {
      if (
        normalizeNullableText(draft[field]) === sentPatch[field] &&
        draft[field] === (updatedVisit[field] ?? "")
      ) {
        next[field] = updatedVisit[field] ?? ""
      }
    } else if (
      normalizeNullableText(draft[field]) === previousServerVisit[field]
    ) {
      next[field] = updatedVisit[field] ?? ""
    }
  }

  if (sentPatch.nextVisitDate !== undefined) {
    if (
      normalizeNullableText(draft.nextVisitDate) === sentPatch.nextVisitDate
    ) {
      next.nextVisitDate = updatedVisit.nextVisitDate ?? ""
    }
  } else if (
    normalizeNullableText(draft.nextVisitDate) ===
    previousServerVisit.nextVisitDate
  ) {
    next.nextVisitDate = updatedVisit.nextVisitDate ?? ""
  }

  if (sentPatch.vitals !== undefined) {
    const sent = sentPatch.vitals ?? EMPTY_VITALS
    const matchesSent =
      vitalsEqual(draft.vitals, sent) &&
      VITAL_KEYS.every(
        (key) => draft.vitals[key] === vitalsToDraft(updatedVisit.vitals)[key],
      )
    if (matchesSent) {
      next.vitals = vitalsToDraft(updatedVisit.vitals)
    }
  } else if (vitalsEqual(draft.vitals, previousServerVisit.vitals)) {
    next.vitals = vitalsToDraft(updatedVisit.vitals)
  }

  if (sentPatch.diagnoses !== undefined) {
    if (diagnosesEqual(draft.diagnoses, sentPatch.diagnoses)) {
      next.diagnoses = updatedVisit.diagnoses.map((d) => ({ ...d }))
    }
  } else if (diagnosesEqual(draft.diagnoses, previousServerVisit.diagnoses)) {
    next.diagnoses = updatedVisit.diagnoses.map((d) => ({ ...d }))
  }

  return next
}

export type VisitAutosaveControllerDeps = {
  readonly initialVisit: FullVisit
  readonly onPatch: (patch: VisitPatch) => Promise<FullVisit>
  readonly onFetchLatest: () => Promise<FullVisit>
  readonly onStateChange?: (snapshot: VisitAutosaveSnapshot) => void
  readonly idleMs?: number
}

export function createVisitAutosaveController(
  deps: VisitAutosaveControllerDeps,
) {
  const idleMs = deps.idleMs ?? AUTOSAVE_IDLE_MS
  let serverVisit: FullVisit = deps.initialVisit
  let draft: VisitDraft = draftFromVisit(deps.initialVisit)
  let status: SaveStatus = "saved"
  let errorKey: TranslationKey | null = null
  let validationError = false
  let inFlight = false
  let inConflict = false
  let conflictServerVisit: FullVisit | null = null
  let queuedNextSave = false
  let timer: ReturnType<typeof setTimeout> | null = null

  function snapshot(): VisitAutosaveSnapshot {
    return {
      serverVisit,
      draft,
      status,
      errorKey,
      validationError,
      inFlight,
      inConflict,
      conflictServerVisit,
    }
  }

  function notify() {
    deps.onStateChange?.(snapshot())
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function scheduleIdleSave() {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, idleMs)
  }

  async function flush(): Promise<void> {
    clearTimer()
    if (inConflict) {
      return
    }
    if (inFlight) {
      queuedNextSave = true
      return
    }
    const built = buildVisitPatch(draft, serverVisit)
    if (!built.ok) {
      validationError = true
      errorKey = "errors.validation"
      status = "unsaved"
      notify()
      return
    }
    if (built.patch === null) {
      validationError = false
      errorKey = null
      status = "saved"
      notify()
      return
    }

    const patchToSend = built.patch
    inFlight = true
    queuedNextSave = false
    validationError = false
    errorKey = null
    status = "saving"
    notify()

    try {
      const updated = await deps.onPatch(patchToSend)
      inFlight = false
      draft = reconcileDraftAfterPatch(draft, patchToSend, serverVisit, updated)
      serverVisit = updated
      if (hasDirtyFields(draft, serverVisit) || queuedNextSave) {
        queuedNextSave = false
        if (hasDirtyFields(draft, serverVisit)) {
          status = "unsaved"
          notify()
          await flush()
          return
        }
      }
      status = "saved"
      notify()
    } catch (error: unknown) {
      inFlight = false
      queuedNextSave = false
      if (
        error instanceof ApiError &&
        (error.status === 409 || error.code === "CONFLICT")
      ) {
        inConflict = true
        status = "conflict"
        errorKey = "errors.conflict"
        clearTimer()
        notify()
        try {
          const latest = await deps.onFetchLatest()
          conflictServerVisit = latest
          notify()
        } catch {
          // Keep conflict state; user can still retry or reload.
        }
        return
      }
      status = "unsaved"
      errorKey =
        error instanceof ApiError ? error.messageKey : "errors.internal"
      notify()
    }
  }

  function updateDraft(updater: (current: VisitDraft) => VisitDraft) {
    draft = updater(draft)
    validationError = false
    if (inConflict) {
      notify()
      return
    }
    if (inFlight) {
      queuedNextSave = true
      notify()
      return
    }
    if (hasDirtyFields(draft, serverVisit)) {
      status = "unsaved"
      errorKey = null
      scheduleIdleSave()
    } else {
      clearTimer()
      status = "saved"
      errorKey = null
    }
    notify()
  }

  function blurField(field: keyof VisitDraft) {
    if (inConflict) {
      return
    }
    if (!isFieldDirty(draft, serverVisit, field)) {
      return
    }
    void flush()
  }

  function saveNow(): Promise<void> {
    if (inConflict) {
      return Promise.resolve()
    }
    return flush()
  }

  async function reloadFromServer(): Promise<void> {
    clearTimer()
    const latest = conflictServerVisit ?? (await deps.onFetchLatest())
    serverVisit = latest
    draft = draftFromVisit(latest)
    inConflict = false
    conflictServerVisit = null
    validationError = false
    errorKey = null
    status = "saved"
    notify()
  }

  async function reapplyLocalEdits(): Promise<void> {
    clearTimer()
    const latest = conflictServerVisit ?? (await deps.onFetchLatest())
    const dirtyComplaint = isFieldDirty(draft, serverVisit, "complaint")
    const dirtyHistory = isFieldDirty(draft, serverVisit, "history")
    const dirtyExam = isFieldDirty(draft, serverVisit, "exam")
    const dirtyPlan = isFieldDirty(draft, serverVisit, "plan")
    const dirtyNextDate = isFieldDirty(draft, serverVisit, "nextVisitDate")
    const dirtyVitals = isFieldDirty(draft, serverVisit, "vitals")
    const dirtyDiagnoses = isFieldDirty(draft, serverVisit, "diagnoses")

    draft = {
      complaint: dirtyComplaint ? draft.complaint : (latest.complaint ?? ""),
      history: dirtyHistory ? draft.history : (latest.history ?? ""),
      exam: dirtyExam ? draft.exam : (latest.exam ?? ""),
      plan: dirtyPlan ? draft.plan : (latest.plan ?? ""),
      nextVisitDate: dirtyNextDate
        ? draft.nextVisitDate
        : (latest.nextVisitDate ?? ""),
      vitals: dirtyVitals ? draft.vitals : vitalsToDraft(latest.vitals),
      diagnoses: dirtyDiagnoses
        ? draft.diagnoses
        : latest.diagnoses.map((d) => ({ ...d })),
    }
    serverVisit = latest
    inConflict = false
    conflictServerVisit = null
    await flush()
  }

  function hasUnsavedEdits(): boolean {
    return (
      status !== "saved" ||
      inFlight ||
      inConflict ||
      hasDirtyFields(draft, serverVisit)
    )
  }

  function confirmNavigation(
    confirmFn: (message: string) => boolean,
    locale: Locale,
  ): boolean {
    if (!hasUnsavedEdits()) {
      return true
    }
    return confirmFn(visitT(locale, "leaveConfirm"))
  }

  function dispose() {
    clearTimer()
  }

  return {
    getSnapshot: snapshot,
    updateDraft,
    blurField,
    saveNow,
    reloadFromServer,
    reapplyLocalEdits,
    hasUnsavedEdits,
    confirmNavigation,
    dispose,
  }
}

export type VisitEditorProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly membership: StaffMembership | null
  readonly onConfirmNavigation?: (message: string) => boolean
  readonly onSignOut?: () => void
  readonly onSwitchClinic?: (nextClinicId: string) => void
  // Drawn under the notes and above "end visit": the prescription.
  readonly children?: ReactNode
  readonly prescriptionUnsaved?: boolean
  readonly savePrescription?: (() => Promise<boolean>) | undefined
}

function RouterNavigationBlocker({
  shouldBlock,
}: {
  readonly shouldBlock: () => boolean
}) {
  useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload: false,
  })
  return null
}

export function shouldBlockInAppNavigation(
  controller: Pick<
    ReturnType<typeof createVisitAutosaveController>,
    "confirmNavigation"
  >,
  confirmFn: (message: string) => boolean,
  locale: Locale,
): boolean {
  return !controller.confirmNavigation(confirmFn, locale)
}

// One question covers the notes and whatever else on the page is unsaved.
export function shouldBlockLeaving(
  controller: Pick<
    ReturnType<typeof createVisitAutosaveController>,
    "confirmNavigation" | "hasUnsavedEdits"
  >,
  alsoUnsaved: boolean,
  confirmFn: (message: string) => boolean,
  locale: Locale,
): boolean {
  if (alsoUnsaved && !controller.hasUnsavedEdits()) {
    return !confirmFn(visitT(locale, "leaveConfirm"))
  }
  return shouldBlockInAppNavigation(controller, confirmFn, locale)
}

export function VisitEditor({
  locale,
  clinicId,
  patientId,
  visitId,
  membership,
  onConfirmNavigation,
  onSignOut,
  onSwitchClinic,
  children,
  prescriptionUnsaved = false,
  savePrescription,
}: VisitEditorProps) {
  const queryClient: QueryClient = useQueryClient()
  const view = visitViewForMembership(membership, clinicId)

  const [trackedScope, setTrackedScope] = useState(`${clinicId}:${visitId}`)
  const currentScope = `${clinicId}:${visitId}`
  if (trackedScope !== currentScope) {
    setTrackedScope(currentScope)
  }

  const visitQuery = useQuery({
    queryKey: visitDetailKey(clinicId, patientId, visitId),
    queryFn: ({ signal }) => getVisit(clinicId, patientId, visitId, signal),
    enabled: view !== null,
  })

  const optionsQuery = useQuery({
    queryKey: visitProviderOptionsKey(clinicId),
    queryFn: ({ signal }) => getVisitProviderOptions(clinicId, signal),
    enabled: view === "full",
  })

  const [notesUnsaved, setNotesUnsaved] = useState(false)

  if (view === null) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      </section>
    )
  }

  if (visitQuery.isLoading) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "services.loading")}</p>
        {children}
      </section>
    )
  }

  if (
    visitQuery.isError &&
    (visitQuery.data === undefined || accessLost(visitQuery.error))
  ) {
    const key: TranslationKey =
      visitQuery.error instanceof ApiError
        ? visitQuery.error.messageKey
        : "errors.internal"
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="alert">{translate(locale, key)}</p>
        {children}
      </section>
    )
  }

  const visit = visitQuery.data
  if (visit === undefined) {
    return null
  }

  if (visit.view === "vitals") {
    return <NurseVitalsView locale={locale} visit={visit} />
  }

  const selfProviderId =
    optionsQuery.data?.data.providers.find((p) => p.isSelf)?.id ?? null
  const editable = canEditVisit(membership, clinicId, visit, selfProviderId)

  const unsavedNotice = [
    ...(notesUnsaved ? [visitT(locale, "notesUnsaved")] : []),
    ...(prescriptionUnsaved ? [visitT(locale, "prescriptionUnsaved")] : []),
  ]
  return (
    <div className="space-y-6 rounded-xl border border-line bg-surface p-4 wide:p-6">
      {visitQuery.isError ? (
        <StaleNotice
          locale={locale}
          onRetry={() => void visitQuery.refetch()}
        />
      ) : null}
      {visit.appointmentId === null || membership === null ? null : (
        <PrevisitAnswers
          locale={locale}
          clinicId={clinicId}
          appointmentId={visit.appointmentId}
          membership={membership}
        />
      )}
      <FullVisitForm
        key={currentScope}
        locale={locale}
        clinicId={clinicId}
        patientId={patientId}
        initialVisit={visit}
        editable={editable}
        queryClient={queryClient}
        onConfirmNavigation={onConfirmNavigation}
        onSignOut={onSignOut}
        onSwitchClinic={onSwitchClinic}
        onUnsavedChange={setNotesUnsaved}
        alsoUnsaved={prescriptionUnsaved}
      />
      {children}
      {visit.appointmentId === null ? null : (
        <div className="space-y-2 border-t border-line pt-4">
          {editable && unsavedNotice.length > 0 ? (
            <p
              role="status"
              className="rounded-lg bg-warn-soft px-3 py-2 text-warn"
            >
              {unsavedNotice.join(" · ")}
            </p>
          ) : null}
          <VisitAppointment
            locale={locale}
            clinicId={clinicId}
            appointmentId={visit.appointmentId}
            editable={editable}
            unsavedPrescription={
              prescriptionUnsaved && savePrescription !== undefined
                ? { save: savePrescription }
                : undefined
            }
          />
        </div>
      )}
    </div>
  )
}

function NurseVitalsView({
  locale,
  visit,
}: {
  readonly locale: Locale
  readonly visit: Extract<Visit, { view: "vitals" }>
}) {
  return (
    <section lang={locale} dir={direction(locale)} className="grid gap-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">{visitT(locale, "vitals")}</h2>
        <span className="text-sm text-muted" dir="auto">
          {formatCairoDateTime(visit.createdAt, locale)}
        </span>
      </header>
      <dl className="grid grid-cols-3 gap-2 wide:grid-cols-4">
        {VITAL_KEYS.map((key) => {
          const val = visit.vitals[key]
          return (
            <div
              key={key}
              className="rounded-lg border border-line bg-surface p-3"
            >
              <dt className="text-sm text-muted">{visitT(locale, key)}</dt>
              <dd className="mt-1 font-semibold">
                <span dir="ltr">{val === null ? "—" : String(val)}</span>
              </dd>
            </div>
          )
        })}
      </dl>
    </section>
  )
}

function FullVisitForm({
  locale,
  clinicId,
  patientId,
  initialVisit,
  editable,
  queryClient,
  onConfirmNavigation,
  onSignOut,
  onSwitchClinic,
  onUnsavedChange,
  alsoUnsaved,
}: {
  readonly onUnsavedChange: (unsaved: boolean) => void
  readonly alsoUnsaved: boolean
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly initialVisit: FullVisit
  readonly editable: boolean
  readonly queryClient: QueryClient
  readonly onConfirmNavigation?: ((message: string) => boolean) | undefined
  readonly onSignOut?: (() => void) | undefined
  readonly onSwitchClinic?: ((nextClinicId: string) => void) | undefined
}) {
  const router = useRouter({ warn: false }) as unknown
  const [snap, setSnap] = useState<VisitAutosaveSnapshot>(() => ({
    serverVisit: initialVisit,
    draft: draftFromVisit(initialVisit),
    status: "saved",
    errorKey: null,
    validationError: false,
    inFlight: false,
    inConflict: false,
    conflictServerVisit: null,
  }))
  const [icdQuery, setIcdQuery] = useState("")
  const [icdResults, setIcdResults] = useState<readonly IcdCodeItem[]>([])
  const [icdSearching, setIcdSearching] = useState(false)
  const [icdError, setIcdError] = useState<TranslationKey | null>(null)
  const [freeTextDiag, setFreeTextDiag] = useState("")

  const controllerRef = useRef<ReturnType<
    typeof createVisitAutosaveController
  > | null>(null)

  if (controllerRef.current === null) {
    controllerRef.current = createVisitAutosaveController({
      initialVisit,
      onPatch: async (patch) => {
        const updated = await patchVisit(
          clinicId,
          patientId,
          initialVisit.id,
          patch,
        )
        if (updated.view !== "full") {
          throw new TypeError("Expected full visit")
        }
        queryClient.setQueryData(
          visitDetailKey(clinicId, patientId, initialVisit.id),
          updated,
        )
        return updated
      },
      onFetchLatest: async () => {
        const latest = await getVisit(clinicId, patientId, initialVisit.id)
        if (latest.view !== "full") {
          throw new TypeError("Expected full visit")
        }
        return latest
      },
      onStateChange: setSnap,
    })
  }

  useEffect(() => {
    const controller = controllerRef.current
    const release = registerUnsaved(
      () => controller?.hasUnsavedEdits() ?? false,
    )
    return () => {
      release()
      controller?.dispose()
    }
  }, [])

  const alsoUnsavedRef = useRef(alsoUnsaved)
  alsoUnsavedRef.current = alsoUnsaved

  useEffect(() => {
    if (typeof window === "undefined") return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (isLeaving()) return
      if (controllerRef.current?.hasUnsavedEdits() || alsoUnsavedRef.current) {
        event.preventDefault()
        event.returnValue = ""
      }
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [])

  const controller = controllerRef.current
  const unsaved = snap.status !== "saved"
  useEffect(() => onUnsavedChange(unsaved), [unsaved, onUnsavedChange])

  function resolveConfirmFn(): (message: string) => boolean {
    if (onConfirmNavigation !== undefined) {
      return onConfirmNavigation
    }
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      return (msg: string) => window.confirm(msg)
    }
    return () => true
  }

  function handleGuardedAction(action: () => void) {
    if (controller.confirmNavigation(resolveConfirmFn(), locale)) {
      action()
    }
  }

  async function handleIcdSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const trimmed = icdQuery.trim()
    if (trimmed === "") return
    setIcdSearching(true)
    setIcdError(null)
    try {
      const result = await searchIcdCodes(clinicId, { q: trimmed })
      setIcdResults(result.data)
    } catch (error: unknown) {
      setIcdError(
        error instanceof ApiError ? error.messageKey : "errors.internal",
      )
    } finally {
      setIcdSearching(false)
    }
  }

  function addDiagnosis(item: Diagnosis) {
    controller.updateDraft((d) => ({
      ...d,
      diagnoses: [...d.diagnoses, item],
    }))
  }

  const statusText =
    snap.status === "saving"
      ? visitT(locale, "saving")
      : snap.status === "conflict"
        ? visitT(locale, "conflict")
        : snap.status === "unsaved"
          ? visitT(locale, "unsaved")
          : visitT(locale, "saved")

  return (
    <section lang={locale} dir={direction(locale)} className="grid gap-4">
      {Boolean(router) && (
        <RouterNavigationBlocker
          shouldBlock={() =>
            shouldBlockLeaving(
              controller,
              alsoUnsavedRef.current,
              resolveConfirmFn(),
              locale,
            )
          }
        />
      )}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{visitT(locale, "current")}</h2>
          <p className="text-sm text-muted">
            {snap.serverVisit.providerName} ·{" "}
            <span dir="auto">
              {formatCairoDateTime(snap.serverVisit.createdAt, locale)}
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="status"
            aria-live="polite"
            className={`rounded-md px-2.5 py-0.5 text-sm font-semibold ${snap.status === "saved" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn"}`}
          >
            {statusText}
          </span>
          {snap.status === "unsaved" && editable && (
            <Button
              variant="secondary"
              onClick={() => void controller.saveNow()}
            >
              {visitT(locale, "retry")}
            </Button>
          )}
          {editable && (
            <Button
              variant="secondary"
              disabled={snap.inFlight || snap.inConflict}
              onClick={() => void controller.saveNow()}
            >
              {translate(locale, "services.save")}
            </Button>
          )}
          {onSignOut && (
            <Button
              variant="secondary"
              onClick={() => handleGuardedAction(onSignOut)}
            >
              {translate(locale, "app.signOut")}
            </Button>
          )}
          {onSwitchClinic && (
            <Button
              variant="secondary"
              onClick={() =>
                handleGuardedAction(() => onSwitchClinic(clinicId))
              }
            >
              {translate(locale, "app.chooseClinic")}
            </Button>
          )}
        </div>
      </header>

      {snap.errorKey && (
        <p
          role="alert"
          className="rounded-md border border-danger bg-danger-soft p-3 text-danger"
        >
          {translate(locale, snap.errorKey)}
        </p>
      )}

      {snap.inConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-warn bg-warn-soft p-4"
        >
          <span className="text-sm font-medium text-warn">
            {visitT(locale, "conflict")}
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => void controller.reloadFromServer()}
            >
              {visitT(locale, "reload")}
            </Button>
            <Button onClick={() => void controller.reapplyLocalEdits()}>
              {visitT(locale, "reapply")}
            </Button>
          </div>
        </div>
      )}

      {textField("complaint")}

      <fieldset className="m-0 border-0 p-0">
        <legend className="mb-1 font-semibold">
          {visitT(locale, "vitals")}
        </legend>
        <div className="grid grid-cols-3 items-end gap-2 wide:grid-cols-7">
          {VITAL_KEYS.map((key) => (
            <Input
              key={key}
              label={visitT(locale, key)}
              dir="ltr"
              inputMode="decimal"
              autoComplete="off"
              disabled={!editable}
              value={snap.draft.vitals[key]}
              onChange={(event) => {
                const value = event.currentTarget.value
                controller.updateDraft((d) => ({
                  ...d,
                  vitals: { ...d.vitals, [key]: value },
                }))
              }}
              onBlur={() => controller.blurField("vitals")}
            />
          ))}
        </div>
      </fieldset>

      {textField("history")}
      {textField("exam")}
      <section className="grid gap-3">
        <h3 className="font-semibold">{visitT(locale, "diagnoses")}</h3>

        {editable && (
          <div className="grid gap-3">
            <form className="flex items-end gap-2" onSubmit={handleIcdSearch}>
              <Input
                label={visitT(locale, "icdSearch")}
                value={icdQuery}
                onChange={(event) => setIcdQuery(event.currentTarget.value)}
              />
              <Button
                type="submit"
                variant="secondary"
                className="shrink-0 whitespace-nowrap"
                disabled={icdSearching}
              >
                {translate(locale, "ui.select")}
              </Button>
            </form>
            <div className="flex items-end gap-2">
              <Input
                label={visitT(locale, "freeTextDiagnosis")}
                value={freeTextDiag}
                onChange={(event) => setFreeTextDiag(event.currentTarget.value)}
              />
              <Button
                variant="secondary"
                onClick={() => {
                  const trimmed = freeTextDiag.trim()
                  if (trimmed === "") return
                  addDiagnosis({
                    icd10Code: null,
                    text: trimmed,
                    isPrimary: snap.draft.diagnoses.length === 0,
                  })
                  setFreeTextDiag("")
                }}
              >
                {visitT(locale, "addDiagnosis")}
              </Button>
            </div>
          </div>
        )}

        {icdError && (
          <p role="status" className="text-sm text-danger">
            {translate(locale, icdError)}
          </p>
        )}

        {icdResults.length > 0 && (
          <ul className="grid gap-2">
            {icdResults.map((item) => (
              <li
                key={item.code}
                className="flex items-center justify-between gap-2 rounded-lg border border-line p-2"
              >
                <span>
                  <span dir="ltr" className="font-mono font-medium">
                    {item.code}
                  </span>{" "}
                  —{" "}
                  {locale === "ar"
                    ? (item.labelAr ?? item.labelEn)
                    : item.labelEn}
                </span>
                <Button
                  variant="secondary"
                  onClick={() =>
                    addDiagnosis({
                      icd10Code: item.code,
                      text:
                        locale === "ar"
                          ? (item.labelAr ?? item.labelEn)
                          : item.labelEn,
                      isPrimary: snap.draft.diagnoses.length === 0,
                    })
                  }
                >
                  {visitT(locale, "addDiagnosis")}
                </Button>
              </li>
            ))}
          </ul>
        )}

        {snap.draft.diagnoses.length === 0 ? (
          <p className="text-sm text-muted">{translate(locale, "ui.noRows")}</p>
        ) : (
          <ul className="grid gap-2">
            {snap.draft.diagnoses.map((diag, index) => (
              <li
                key={`${diag.icd10Code ?? "free"}-${diag.text}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-pri-soft px-3 py-2"
              >
                <span>
                  {diag.icd10Code !== null && (
                    <span dir="ltr" className="me-2 font-mono font-medium">
                      {diag.icd10Code}
                    </span>
                  )}
                  {diag.text}
                </span>
                {editable && (
                  <div className="flex items-center gap-2">
                    <label className="flex min-h-11 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={diag.isPrimary}
                        onChange={() => {
                          controller.updateDraft((d) => ({
                            ...d,
                            diagnoses: d.diagnoses.map((item, i) => ({
                              ...item,
                              isPrimary: i === index ? !item.isPrimary : false,
                            })),
                          }))
                        }}
                      />
                      {visitT(locale, "primary")}
                    </label>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        controller.updateDraft((d) => ({
                          ...d,
                          diagnoses: d.diagnoses.filter((_, i) => i !== index),
                        }))
                      }}
                    >
                      {visitT(locale, "remove")}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {textField("plan")}
      <Input
        label={visitT(locale, "nextVisitDate")}
        type="date"
        dir="ltr"
        disabled={!editable}
        value={snap.draft.nextVisitDate}
        onChange={(event) => {
          const value = event.currentTarget.value
          controller.updateDraft((d) => ({ ...d, nextVisitDate: value }))
        }}
        onBlur={() => controller.blurField("nextVisitDate")}
      />
    </section>
  )

  function textField(field: (typeof TEXT_FIELDS)[number]) {
    return (
      <TextArea
        label={visitT(locale, field)}
        rows={2}
        disabled={!editable}
        value={snap.draft[field]}
        onChange={(event) => {
          const value = event.currentTarget.value
          controller.updateDraft((d) => ({ ...d, [field]: value }))
        }}
        onBlur={() => controller.blurField(field)}
      />
    )
  }
}

export type VisitsPageProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
  readonly renderVisitLink?: (visit: Visit) => ReactNode
  readonly onVisitCreated?: (visit: Visit) => void
}

export function VisitsPage({
  locale,
  clinicId,
  patientId,
  membership,
  renderVisitLink,
  onVisitCreated,
}: VisitsPageProps) {
  const queryClient = useQueryClient()
  const view = visitViewForMembership(membership, clinicId)
  const canStart = canStartVisit(membership, clinicId)
  const [page, setPage] = useState(1)
  const [selectedProviderId, setSelectedProviderId] = useState<string>("")
  const [trackedClinic, setTrackedClinic] = useState(clinicId)
  if (trackedClinic !== clinicId) {
    setTrackedClinic(clinicId)
    setPage(1)
    setSelectedProviderId("")
  }

  const visitsQuery = useQuery({
    queryKey: visitsListKey(clinicId, patientId, page),
    queryFn: ({ signal }) => listVisits(clinicId, patientId, { page }, signal),
    enabled: view !== null,
  })

  const optionsQuery = useQuery({
    queryKey: visitProviderOptionsKey(clinicId),
    queryFn: ({ signal }) => getVisitProviderOptions(clinicId, signal),
    enabled: canStart,
  })

  const todayQuery = useQuery({
    queryKey: patientTodayKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientToday(clinicId, patientId, signal),
    enabled: canStart,
  })

  const providers = optionsQuery.data?.data.providers ?? []
  const today = todayQuery.data ?? []
  const visits = visitsQuery.data?.data ?? []
  const resolvedProviderId =
    membership === null
      ? null
      : resolveStartProviderId({
          role: membership.role,
          providers,
          // An owner starts with the doctor the patient is booked with.
          appointmentProviderId:
            selectedProviderId === ""
              ? appointmentForVisit(today, visits, null)?.providerId
              : null,
          selectedProviderId:
            selectedProviderId === "" ? null : selectedProviderId,
        })

  const appointment =
    resolvedProviderId === null
      ? null
      : appointmentForVisit(today, visits, resolvedProviderId)

  const startMutation = useMutation({
    mutationFn: () => {
      if (resolvedProviderId === null) {
        throw new Error("No provider selected")
      }
      return startVisit(clinicId, patientId, resolvedProviderId)
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: ["appointments", clinicId] }),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({
        queryKey: ["visits", clinicId, patientId, "list"],
      })
      onVisitCreated?.(created)
    },
  })

  if (view === null) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      </section>
    )
  }

  const total = visitsQuery.data?.total ?? 0
  const hasNext = page * VISITS_PAGE_SIZE < total

  return (
    <section lang={locale} dir={direction(locale)} className="grid gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold text-ink">
          {visitT(locale, "title")}
        </h2>
        {canStart && (
          <div className="flex flex-wrap items-end gap-2">
            {appointment !== null && page === 1 && (
              <p className="self-center text-sm text-muted">
                {visitT(locale, "appointment")}{" "}
                <span dir="auto">
                  {formatCairoTime(appointment.startsAt, locale)}
                </span>
              </p>
            )}
            {membership?.role === "owner" && providers.length > 0 && (
              <Select
                label={visitT(locale, "provider")}
                value={resolvedProviderId ?? ""}
                onChange={(event) =>
                  setSelectedProviderId(event.currentTarget.value)
                }
                options={providers.map((p) => ({
                  value: p.id,
                  label: p.name,
                }))}
              />
            )}
            <Button
              disabled={resolvedProviderId === null || startMutation.isPending}
              onClick={() => startMutation.mutate()}
            >
              {visitT(locale, "new")}
            </Button>
          </div>
        )}
      </header>

      {startMutation.isError && (
        <p role="alert" className="text-sm text-danger">
          {translate(
            locale,
            startMutation.error instanceof ApiError
              ? startMutation.error.messageKey
              : "errors.internal",
          )}
        </p>
      )}

      {visitsQuery.isLoading ? (
        <p role="status">{translate(locale, "services.loading")}</p>
      ) : visitsQuery.isError ? (
        <p role="alert" className="text-sm text-danger">
          {translate(
            locale,
            visitsQuery.error instanceof ApiError
              ? visitsQuery.error.messageKey
              : "errors.internal",
          )}
        </p>
      ) : visits.length === 0 ? (
        <p className="text-sm text-muted">{translate(locale, "ui.noRows")}</p>
      ) : (
        <ul className="grid gap-3">
          {visits.map((visit) => (
            <li
              key={visit.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface p-4"
            >
              <div className="grid gap-1">
                <span className="font-medium text-ink">
                  {visit.providerName}
                </span>
                <span className="text-sm text-muted" dir="auto">
                  {formatCairoDateTime(visit.createdAt, locale)}
                </span>
                {visit.view === "full" && visit.nextVisitDate !== null && (
                  <span className="text-xs text-muted">
                    {visitT(locale, "nextVisitDate")}:{" "}
                    <span dir="auto">
                      {formatCalendarDate(visit.nextVisitDate, locale)}
                    </span>
                  </span>
                )}
              </div>
              {renderVisitLink ? (
                renderVisitLink(visit)
              ) : (
                <span className="text-xs text-muted" dir="ltr">
                  {visit.id}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={page <= 1}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          {translate(locale, "services.previous")}
        </Button>
        <Button
          variant="secondary"
          disabled={!hasNext}
          onClick={() => setPage((p) => p + 1)}
        >
          {translate(locale, "services.next")}
        </Button>
      </div>
    </section>
  )
}

export { EMPTY_VITALS }
