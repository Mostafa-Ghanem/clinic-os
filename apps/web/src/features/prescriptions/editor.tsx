import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type CheckKind,
  MAX_ITEMS,
  type PrescriptionCheck,
  type PrescriptionDto,
  type PrescriptionPut,
  prescriptionPutSchema,
} from "@clinic-os/shared/prescriptions"
import { Combobox } from "@clinic-os/ui/combobox"
import { Button, Input, TextArea } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { useBlocker, useRouter } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError, formatCairoDateTime } from "../../lib/client.ts"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import { isLeaving, registerUnsaved } from "../../lib/unsaved.ts"
import {
  type DrugOption,
  getPrescription,
  putPrescription,
  searchDrugs,
} from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const rxT = featureTranslator(arMessages, enMessages)
export type RxKey = keyof typeof arMessages

export type PrescriptionItemDraft = {
  readonly key: string
  readonly drugId: string | null
  readonly drugLabel: {
    readonly nameAr: string | null
    readonly nameEn: string | null
  } | null
  readonly freeText: string
  readonly dose: string
  readonly frequency: string
  readonly duration: string
  readonly route: string
}

export type PrescriptionDraft = {
  readonly advice: string
  readonly nextVisitDate: string
  readonly items: readonly PrescriptionItemDraft[]
}

export type PrescriptionEditorSnapshot = {
  readonly serverPrescription: PrescriptionDto | null
  readonly savedStamp: string | null
  readonly draft: PrescriptionDraft
  readonly checks: readonly PrescriptionCheck[]
  readonly blockedItems: ReadonlyMap<number, RxKey>
  readonly saving: boolean
  // A save was refused as incomplete, so empty required fields are marked.
  readonly showMissing: boolean
  readonly savedSuccess: boolean
  readonly inConflict: boolean
  readonly conflictLatest: PrescriptionDto | null
  readonly errorKey: TranslationKey | null
}

let itemKeyCounter = 0
function nextItemKey(): string {
  itemKeyCounter += 1
  return `rx-item-${itemKeyCounter}`
}

export function prescriptionKey(
  clinicId: string,
  patientId: string,
  visitId: string,
) {
  return ["prescriptions", clinicId, patientId, visitId] as const
}

// The patient header shows the last prescription from its own cache entry.
export async function invalidateAfterSave(
  client: QueryClient,
  clinicId: string,
  patientId: string,
  visitId: string,
): Promise<void> {
  await Promise.all(
    [visitId, "last"].map((key) =>
      invalidateVisitPrescription(client, clinicId, patientId, key),
    ),
  )
}

export function invalidateVisitPrescription(
  client: QueryClient,
  clinicId: string,
  patientId: string,
  visitId: string,
): Promise<void> {
  return client.invalidateQueries({
    queryKey: prescriptionKey(clinicId, patientId, visitId),
    exact: true,
  })
}

export function canAccessPrescription(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    (membership.role === "owner" || membership.role === "doctor")
  )
}

export function checkLabelKey(kind: CheckKind): RxKey {
  switch (kind) {
    case "allergy":
      return "allergy"
    case "interaction":
      return "interaction"
    case "unverified":
      return "unverified"
    case "allergies_unrecorded":
      return "allergiesUnrecorded"
  }
}

export function parseBlockedItems(error: unknown): ReadonlyMap<number, RxKey> {
  const result = new Map<number, RxKey>()
  if (!(error instanceof ApiError) || error.details === undefined) {
    return result
  }
  for (const detail of error.details) {
    const match = /^(?:body\.)?items\.([0-9]+)$/.exec(detail.path)
    if (match === null) continue
    const index = Number(match[1])
    if (!Number.isSafeInteger(index)) continue
    const code = detail.code
    if (code === "allergy" || code === "interaction" || code === "unverified") {
      result.set(index, checkLabelKey(code))
    } else if (code === "allergies_unrecorded") {
      result.set(index, "allergiesUnrecorded")
    } else {
      result.set(index, "allergy")
    }
  }
  return result
}

export function emptyItemDraft(): PrescriptionItemDraft {
  return {
    key: nextItemKey(),
    drugId: null,
    drugLabel: null,
    freeText: "",
    dose: "",
    frequency: "",
    duration: "",
    route: "",
  }
}

export function draftFromPrescription(
  prescription: PrescriptionDto | null,
): PrescriptionDraft {
  if (prescription === null) {
    return {
      advice: "",
      nextVisitDate: "",
      items: [emptyItemDraft()],
    }
  }
  const sorted = [...prescription.items].sort((a, b) => a.position - b.position)
  return {
    advice: prescription.advice ?? "",
    nextVisitDate: prescription.nextVisitDate ?? "",
    items: sorted.map((item) => ({
      key: item.id,
      drugId: item.drugId,
      drugLabel: item.drugLabel,
      freeText: item.freeText ?? "",
      dose: item.dose,
      frequency: item.frequency,
      duration: item.duration,
      route: item.route ?? "",
    })),
  }
}

function nullableTrimmed(value: string): string | null {
  const trimmed = value.trim()
  return trimmed === "" ? null : trimmed
}

export function buildPrescriptionPut(
  draft: PrescriptionDraft,
  expectedUpdatedAt: string | null,
):
  | { readonly ok: true; readonly body: PrescriptionPut }
  | { readonly ok: false } {
  const raw: PrescriptionPut = {
    expectedUpdatedAt,
    advice: nullableTrimmed(draft.advice),
    nextVisitDate: nullableTrimmed(draft.nextVisitDate),
    items: draft.items.map((item) => ({
      drugId: item.drugId,
      freeText: item.drugId === null ? nullableTrimmed(item.freeText) : null,
      dose: item.dose.trim(),
      frequency: item.frequency.trim(),
      duration: item.duration.trim(),
      route: nullableTrimmed(item.route),
    })),
  }
  const parsed = prescriptionPutSchema.safeParse(raw)
  if (!parsed.success) {
    return { ok: false }
  }
  return { ok: true, body: parsed.data }
}

export type RequiredField = "freeText" | "dose" | "frequency" | "duration"

export function missingFields(item: PrescriptionItemDraft): RequiredField[] {
  return (["freeText", "dose", "frequency", "duration"] as const).filter(
    (field) =>
      (field !== "freeText" || item.drugId === null) &&
      item[field].trim() === "",
  )
}

// True while the screen shows anything the saved prescription does not.
export function hasUnsavedPrescription(
  snapshot: Pick<
    PrescriptionEditorSnapshot,
    "draft" | "serverPrescription" | "saving" | "inConflict"
  >,
): boolean {
  if (snapshot.saving || snapshot.inConflict) return true
  const content = (draft: PrescriptionDraft) =>
    JSON.stringify([
      draft.advice,
      draft.nextVisitDate,
      draft.items.map((item) => [
        item.drugId,
        item.freeText,
        item.dose,
        item.frequency,
        item.duration,
        item.route,
      ]),
    ])
  return (
    content(snapshot.draft) !==
    content(draftFromPrescription(snapshot.serverPrescription))
  )
}

export type PrescriptionControllerDeps = {
  readonly initialPrescription: PrescriptionDto | null
  readonly onSave: (body: PrescriptionPut) => Promise<PrescriptionDto>
  readonly onFetchLatest: () => Promise<PrescriptionDto | null>
  readonly onSuccess?: (saved: PrescriptionDto) => void
  readonly onStateChange?: (snapshot: PrescriptionEditorSnapshot) => void
}

export function createPrescriptionController(deps: PrescriptionControllerDeps) {
  let serverPrescription = deps.initialPrescription
  let savedStamp: string | null = deps.initialPrescription?.updatedAt ?? null
  let draft = draftFromPrescription(deps.initialPrescription)
  let checks: readonly PrescriptionCheck[] =
    deps.initialPrescription?.checks ?? []
  let blockedItems: ReadonlyMap<number, RxKey> = new Map()
  let saving = false
  let showMissing = false
  let savedSuccess = false
  let inConflict = false
  let conflictLatest: PrescriptionDto | null = null
  let errorKey: TranslationKey | null = null

  function snapshot(): PrescriptionEditorSnapshot {
    return {
      serverPrescription,
      savedStamp,
      draft,
      checks,
      blockedItems,
      saving,
      showMissing,
      savedSuccess,
      inConflict,
      conflictLatest,
      errorKey,
    }
  }

  function notify() {
    deps.onStateChange?.(snapshot())
  }

  function updateDraft(
    updater: (current: PrescriptionDraft) => PrescriptionDraft,
  ) {
    draft = updater(draft)
    savedSuccess = false
    blockedItems = new Map()
    errorKey = null
    notify()
  }

  function addItem(drug?: DrugOption) {
    if (draft.items.length >= MAX_ITEMS) return
    const next: PrescriptionItemDraft =
      drug === undefined
        ? emptyItemDraft()
        : {
            ...emptyItemDraft(),
            drugId: drug.id,
            drugLabel: { nameAr: drug.nameAr, nameEn: drug.nameEn },
          }
    updateDraft((current) => ({
      ...current,
      items: [...current.items, next],
    }))
  }

  function removeItem(index: number) {
    updateDraft((current) => ({
      ...current,
      items: current.items.filter((_, i) => i !== index),
    }))
  }

  async function saveWithStamp(stamp: string | null): Promise<void> {
    if (saving) return
    const built = buildPrescriptionPut(draft, stamp)
    if (!built.ok) {
      showMissing = true
      errorKey = "errors.validation"
      savedSuccess = false
      notify()
      return
    }
    saving = true
    showMissing = false
    savedSuccess = false
    errorKey = null
    blockedItems = new Map()
    notify()
    const sent = draft

    try {
      const saved = await deps.onSave(built.body)
      saving = false
      serverPrescription = saved
      savedStamp = saved.updatedAt
      // Anything typed since the save started stays, still unsaved.
      const untouched = draft === sent
      if (untouched) draft = draftFromPrescription(saved)
      checks = saved.checks
      inConflict = false
      conflictLatest = null
      savedSuccess = untouched
      deps.onSuccess?.(saved)
      notify()
    } catch (error: unknown) {
      saving = false
      savedSuccess = false
      if (
        error instanceof ApiError &&
        (error.status === 409 || error.code === "CONFLICT")
      ) {
        inConflict = true
        errorKey = "errors.conflict"
        notify()
        try {
          conflictLatest = await deps.onFetchLatest()
          notify()
        } catch {
          // Keep draft intact even if refetch fails.
        }
        return
      }
      if (error instanceof ApiError && error.status === 400) {
        blockedItems = parseBlockedItems(error)
        errorKey = error.messageKey
        notify()
        return
      }
      errorKey =
        error instanceof ApiError ? error.messageKey : "errors.internal"
      notify()
    }
  }

  let running: Promise<void> = Promise.resolve()

  // A press while a save is running joins it.
  function save(): Promise<void> {
    if (inConflict) return Promise.resolve()
    if (!saving) running = saveWithStamp(savedStamp)
    return running
  }

  async function reloadFromServer(): Promise<void> {
    const latest =
      conflictLatest !== null ? conflictLatest : await deps.onFetchLatest()
    serverPrescription = latest
    savedStamp = latest?.updatedAt ?? null
    draft = draftFromPrescription(latest)
    checks = latest?.checks ?? []
    blockedItems = new Map()
    inConflict = false
    conflictLatest = null
    errorKey = null
    savedSuccess = false
    notify()
  }

  async function reapplyLocalEdits(): Promise<void> {
    const latest =
      conflictLatest !== null ? conflictLatest : await deps.onFetchLatest()
    const nextStamp = latest?.updatedAt ?? null
    inConflict = false
    conflictLatest = null
    running = saveWithStamp(nextStamp)
    await running
  }

  return {
    getSnapshot: snapshot,
    updateDraft,
    addItem,
    removeItem,
    save,
    settled: () => running,
    reloadFromServer,
    reapplyLocalEdits,
  }
}

// True when nothing on screen is left out of the saved prescription.
export async function savePrescriptionNow(
  controller: Pick<
    ReturnType<typeof createPrescriptionController>,
    "save" | "settled" | "getSnapshot"
  >,
): Promise<boolean> {
  // A save already on its way may be all that is needed.
  await controller.settled()
  if (hasUnsavedPrescription(controller.getSnapshot())) await controller.save()
  return !hasUnsavedPrescription(controller.getSnapshot())
}

export type PrescriptionEditorProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly membership: StaffMembership | null
  // Shown once a prescription is saved.
  readonly printHref?: string | undefined
  // Told when the screen shows something the saved prescription does not.
  readonly onUnsavedChange?: ((unsaved: boolean) => void) | undefined
  // Off where the page around it already asks before leaving.
  readonly warnOnLeave?: boolean | undefined
  // Hands the page a way to save, for ending the visit.
  readonly onSaveReady?: ((save: () => Promise<boolean>) => void) | undefined
}

function itemDrugDisplay(
  locale: Locale,
  item: PrescriptionItemDraft,
): string | null {
  if (item.drugId === null || item.drugLabel === null) {
    return null
  }
  return locale === "ar"
    ? (item.drugLabel.nameAr ?? item.drugLabel.nameEn ?? item.drugId)
    : (item.drugLabel.nameEn ?? item.drugLabel.nameAr ?? item.drugId)
}

export function PrescriptionEditor({
  locale,
  clinicId,
  patientId,
  visitId,
  membership,
  printHref,
  onUnsavedChange,
  warnOnLeave = true,
  onSaveReady,
}: PrescriptionEditorProps) {
  const queryClient = useQueryClient()
  const allowed = canAccessPrescription(membership, clinicId)
  const scopeKey = `${clinicId}:${membership?.role ?? ""}:${patientId}:${visitId}`
  const [trackedScope, setTrackedScope] = useState(scopeKey)
  if (trackedScope !== scopeKey) {
    setTrackedScope(scopeKey)
  }

  const rxQuery = useQuery({
    queryKey: prescriptionKey(clinicId, patientId, visitId),
    queryFn: ({ signal }) =>
      getPrescription(clinicId, patientId, visitId, signal),
    enabled: allowed,
  })

  if (!allowed) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      </section>
    )
  }

  if (rxQuery.isLoading) {
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="status">{translate(locale, "services.loading")}</p>
      </section>
    )
  }

  if (
    rxQuery.isError &&
    (rxQuery.data === undefined || accessLost(rxQuery.error))
  ) {
    const key: TranslationKey =
      rxQuery.error instanceof ApiError
        ? rxQuery.error.messageKey
        : "errors.internal"
    return (
      <section lang={locale} dir={direction(locale)} className="grid gap-4">
        <p role="alert">{translate(locale, key)}</p>
      </section>
    )
  }

  return (
    <>
      {rxQuery.isError ? (
        <StaleNotice locale={locale} onRetry={() => void rxQuery.refetch()} />
      ) : null}
      <PrescriptionForm
        key={scopeKey}
        locale={locale}
        clinicId={clinicId}
        patientId={patientId}
        visitId={visitId}
        initialPrescription={rxQuery.data ?? null}
        queryClient={queryClient}
        printHref={printHref}
        onUnsavedChange={onUnsavedChange}
        warnOnLeave={warnOnLeave}
        onSaveReady={onSaveReady}
      />
    </>
  )
}

function NavigationBlocker({ locale }: { readonly locale: Locale }) {
  useBlocker({
    shouldBlockFn: () => !window.confirm(rxT(locale, "leaveConfirm")),
    enableBeforeUnload: false,
  })
  return null
}

// Asks before an unsaved draft is left behind, by a link or inside the app.
function LeaveWarning({ locale }: { readonly locale: Locale }) {
  const router = useRouter({ warn: false }) as unknown
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (isLeaving()) return
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", ask)
    return () => window.removeEventListener("beforeunload", ask)
  }, [])
  return router ? <NavigationBlocker locale={locale} /> : null
}

function PrescriptionForm({
  locale,
  clinicId,
  patientId,
  visitId,
  initialPrescription,
  queryClient,
  printHref,
  onUnsavedChange,
  warnOnLeave,
  onSaveReady,
}: {
  readonly onSaveReady: PrescriptionEditorProps["onSaveReady"]
  readonly warnOnLeave: boolean
  readonly onUnsavedChange: ((unsaved: boolean) => void) | undefined
  readonly printHref: string | undefined
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly initialPrescription: PrescriptionDto | null
  readonly queryClient: QueryClient
}) {
  const [controller] = useState(() =>
    createPrescriptionController({
      initialPrescription,
      onSave: (body) => putPrescription(clinicId, patientId, visitId, body),
      onFetchLatest: () => getPrescription(clinicId, patientId, visitId),
      onSuccess: () => {
        void invalidateAfterSave(queryClient, clinicId, patientId, visitId)
      },
      onStateChange: (next) => setSnap(next),
    }),
  )
  const [snap, setSnap] = useState<PrescriptionEditorSnapshot>(() =>
    controller.getSnapshot(),
  )
  const [drugQuery, setDrugQuery] = useState("")
  const searched = drugQuery.trim()
  const drugSearch = useQuery({
    queryKey: ["drugs", clinicId, searched],
    queryFn: ({ signal }) => searchDrugs(clinicId, { q: searched }, signal),
    enabled: searched !== "",
  })
  const drugResults = searched === "" ? [] : (drugSearch.data?.data ?? [])
  const drugName = (drug: DrugOption) =>
    locale === "ar"
      ? (drug.nameAr ?? drug.nameEn ?? drug.id)
      : (drug.nameEn ?? drug.nameAr ?? drug.id)

  const unsaved = hasUnsavedPrescription(snap)
  useEffect(() => onUnsavedChange?.(unsaved), [unsaved, onUnsavedChange])
  useEffect(
    () => onSaveReady?.(() => savePrescriptionNow(controller)),
    [controller, onSaveReady],
  )
  useEffect(
    () =>
      registerUnsaved(() => hasUnsavedPrescription(controller.getSnapshot())),
    [controller],
  )

  function pickDrug(id: string) {
    const drug = drugResults.find((found) => found.id === id)
    if (drug === undefined) return
    // The untouched first row would otherwise stay empty and fail the save.
    const [only, second] = controller.getSnapshot().draft.items
    if (
      only !== undefined &&
      second === undefined &&
      only.drugId === null &&
      `${only.freeText}${only.dose}${only.frequency}${only.duration}${only.route}` ===
        ""
    ) {
      controller.removeItem(0)
    }
    controller.addItem(drug)
    setDrugQuery("")
  }

  const required = (item: PrescriptionItemDraft, field: RequiredField) =>
    snap.showMissing && missingFields(item).includes(field)
      ? { error: rxT(locale, "required") }
      : {}

  const warnChecks = snap.checks.filter((c) => c.severity === "warn")
  const blockChecks = snap.checks.filter((c) => c.severity === "block")

  return (
    <section lang={locale} dir={direction(locale)} className="grid gap-4">
      {warnOnLeave && unsaved ? <LeaveWarning locale={locale} /> : null}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{rxT(locale, "title")}</h2>
          {snap.savedStamp !== null && (
            <p className="text-sm text-muted" dir="auto">
              {formatCairoDateTime(snap.savedStamp, locale)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {snap.savedSuccess && (
            <span role="status" className="text-sm font-semibold text-ok">
              {rxT(locale, "saved")}
            </span>
          )}
          {/* The print page shows the saved copy, so an edited dose must be
              saved before it can be printed. */}
          {snap.savedStamp === null ||
          printHref === undefined ? null : unsaved ? (
            <span role="status" className="text-sm text-warn">
              {rxT(locale, "saveBeforePrint")}
            </span>
          ) : (
            <a
              className="inline-flex min-h-11 items-center font-semibold underline"
              href={printHref}
            >
              {rxT(locale, "print")}
            </a>
          )}
          <Button
            disabled={
              snap.draft.items.length === 0 || snap.saving || snap.inConflict
            }
            onClick={() => void controller.save()}
          >
            {translate(locale, "services.save")}
          </Button>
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
            {rxT(locale, "conflict")}
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              onClick={() => void controller.reloadFromServer()}
            >
              {rxT(locale, "reload")}
            </Button>
            <Button onClick={() => void controller.reapplyLocalEdits()}>
              {rxT(locale, "reapply")}
            </Button>
          </div>
        </div>
      )}

      {blockChecks.length > 0 && (
        <div
          role="alert"
          className="grid gap-1 rounded-md border border-danger bg-danger-soft p-3 text-danger"
        >
          <strong className="font-semibold">
            {rxT(locale, "blockBanner")}
          </strong>
          {blockChecks.map((check) => (
            <span key={`${check.kind}-${check.positions.join(",")}`}>
              {rxT(locale, checkLabelKey(check.kind))} (
              <span dir="ltr">{check.positions.join(", ")}</span>)
            </span>
          ))}
        </div>
      )}

      {warnChecks.length > 0 && (
        <div
          role="status"
          className="grid gap-1 rounded-md border border-warn bg-warn-soft p-3 text-warn"
        >
          <strong className="font-semibold">{rxT(locale, "warnBanner")}</strong>
          {warnChecks.map((check) => (
            <span key={`${check.kind}-${check.positions.join(",")}`}>
              {rxT(locale, checkLabelKey(check.kind))} (
              <span dir="ltr">{check.positions.join(", ")}</span>)
            </span>
          ))}
        </div>
      )}

      <div className="space-y-2">
        <Combobox
          label={rxT(locale, "drugSearch")}
          query={drugQuery}
          onQueryChange={setDrugQuery}
          options={drugResults.map((drug) => ({
            id: drug.id,
            label: drugName(drug),
            disabled: snap.draft.items.length >= MAX_ITEMS,
          }))}
          onPick={pickDrug}
          emptyLabel={
            searched === ""
              ? rxT(locale, "drugHint")
              : drugSearch.isError
                ? translate(
                    locale,
                    drugSearch.error instanceof ApiError
                      ? drugSearch.error.messageKey
                      : "errors.internal",
                  )
                : rxT(locale, "noDrug")
          }
          busyLabel={
            drugSearch.isFetching
              ? translate(locale, "services.loading")
              : undefined
          }
        />
        <p
          role="note"
          className="rounded-lg bg-warn-soft px-3 py-2 text-sm font-semibold text-warn"
        >
          {rxT(locale, "synthetic")}
        </p>
      </div>

      <div className="grid gap-4">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">{rxT(locale, "drug")}</h3>
          <Button
            variant="secondary"
            disabled={snap.draft.items.length >= MAX_ITEMS}
            onClick={() => controller.addItem()}
          >
            {rxT(locale, "add")}
          </Button>
        </div>

        {snap.draft.items.map((item, index) => {
          const blockedKey = snap.blockedItems.get(index)
          const selectedDrugName = itemDrugDisplay(locale, item)
          const rowBorder =
            blockedKey !== undefined
              ? "border-danger bg-danger-soft"
              : "border-line"
          return (
            <div
              key={item.key}
              aria-invalid={blockedKey !== undefined ? true : undefined}
              className={`grid gap-3 rounded-lg border p-3 ${rowBorder}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium text-ink">
                  <span dir="ltr">#{index + 1}</span>{" "}
                  {selectedDrugName ?? rxT(locale, "typedDrug")}
                </span>
                <Button
                  variant="secondary"
                  onClick={() => controller.removeItem(index)}
                >
                  {rxT(locale, "remove")}
                </Button>
              </div>

              {blockedKey !== undefined && (
                <p role="alert" className="text-sm font-medium text-danger">
                  {rxT(locale, blockedKey)}
                </p>
              )}

              {selectedDrugName === null && (
                <Input
                  label={rxT(locale, "freeText")}
                  {...required(item, "freeText")}
                  value={item.freeText}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    controller.updateDraft((d) => ({
                      ...d,
                      items: d.items.map((entry, i) =>
                        i === index ? { ...entry, freeText: value } : entry,
                      ),
                    }))
                  }}
                />
              )}

              <div className="grid grid-cols-2 gap-2 wide:grid-cols-4">
                <Input
                  label={rxT(locale, "dose")}
                  {...required(item, "dose")}
                  dir="auto"
                  value={item.dose}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    controller.updateDraft((d) => ({
                      ...d,
                      items: d.items.map((entry, i) =>
                        i === index ? { ...entry, dose: value } : entry,
                      ),
                    }))
                  }}
                />
                <Input
                  label={rxT(locale, "frequency")}
                  {...required(item, "frequency")}
                  dir="auto"
                  value={item.frequency}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    controller.updateDraft((d) => ({
                      ...d,
                      items: d.items.map((entry, i) =>
                        i === index ? { ...entry, frequency: value } : entry,
                      ),
                    }))
                  }}
                />
                <Input
                  label={rxT(locale, "duration")}
                  {...required(item, "duration")}
                  dir="auto"
                  value={item.duration}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    controller.updateDraft((d) => ({
                      ...d,
                      items: d.items.map((entry, i) =>
                        i === index ? { ...entry, duration: value } : entry,
                      ),
                    }))
                  }}
                />
                <Input
                  label={rxT(locale, "route")}
                  value={item.route}
                  onChange={(event) => {
                    const value = event.currentTarget.value
                    controller.updateDraft((d) => ({
                      ...d,
                      items: d.items.map((entry, i) =>
                        i === index ? { ...entry, route: value } : entry,
                      ),
                    }))
                  }}
                />
              </div>
            </div>
          )
        })}
      </div>

      <div className="grid gap-3">
        <TextArea
          label={rxT(locale, "advice")}
          rows={2}
          value={snap.draft.advice}
          onChange={(event) => {
            const value = event.currentTarget.value
            controller.updateDraft((d) => ({ ...d, advice: value }))
          }}
        />
        <Input
          label={rxT(locale, "nextVisitDate")}
          type="date"
          dir="ltr"
          value={snap.draft.nextVisitDate}
          onChange={(event) => {
            const value = event.currentTarget.value
            controller.updateDraft((d) => ({ ...d, nextVisitDate: value }))
          }}
        />
      </div>
    </section>
  )
}
