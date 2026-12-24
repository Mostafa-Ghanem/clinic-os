import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import type { Appointment } from "@clinic-os/shared/appointments"
import type { ChargeDto, Ledger } from "@clinic-os/shared/billing"
import type { Role } from "@clinic-os/shared/permissions"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { ErrorState, Loading } from "@clinic-os/ui/states"
import { Tag } from "@clinic-os/ui/tag"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useReducer, useRef, useState } from "react"
import { formatEgp } from "../../lib/client.ts"
import { focusCard } from "../scheduling/reception/focus.ts"
import { createPayment, getLedger } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import { getPatientVisits, patientVisitsKey } from "./coming-visits.ts"
import enMessages from "./en.json" with { type: "json" }
import { checkFee, type FeeLedger, visitTarget } from "./fee-rule.ts"
import {
  billingErrorKey,
  ChargeForm,
  canReadBilling,
  canWriteBilling,
  defaultMintKey,
  FeeList,
  piastresToInput,
  useServiceNames,
} from "./page.tsx"
import {
  createQuickPayController,
  type QuickPayController,
  QuickPayPatient,
} from "./quick-pay.tsx"

const billingT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

// How many finished patients' ledgers are read at once.
export const LEDGERS_AT_ONCE = 3

export function createLimiter(max: number) {
  let running = 0
  const queue: (() => void)[] = []
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (running >= max) await new Promise<void>((go) => queue.push(go))
    else running += 1
    try {
      return await task()
    } finally {
      const next = queue.shift()
      if (next === undefined) running -= 1
      else next()
    }
  }
}

const limit = createLimiter(LEDGERS_AT_ONCE)

export type VisitDue =
  | {
      readonly state: "due"
      readonly piastres: number
      // The first unpaid charge of the visit, and what it still needs.
      readonly chargeId: string
      readonly chargePiastres: number
    }
  | { readonly state: "paid" }
  // No fee recorded for this visit, or not on the newest page of the ledger.
  // "unlinked": a fee was recorded that day without naming a visit.
  | { readonly state: "noCharge" | "unknown" }
  // Fees with no visit link that may already cover this one.
  | { readonly state: "unlinked"; readonly charges: readonly ChargeDto[] }

type DueVisit = Pick<Appointment, "id" | "serviceId" | "startsAt">

export function visitDue(
  ledger: Ledger & Pick<FeeLedger, "closedVisits">,
  visit: DueVisit,
): VisitDue {
  const check = checkFee(ledger, visitTarget(visit))
  if (check.state === "none") return { state: "noCharge" }
  if (check.state === "unknown") return { state: "unknown" }
  if (check.state === "unlinked") {
    return { state: "unlinked", charges: check.charges }
  }
  const { charges } = check
  const unpaid = charges.find((charge) => charge.outstandingPiastres > 0)
  const outstanding = charges.reduce(
    (sum, charge) => sum + charge.outstandingPiastres,
    0,
  )
  // Money paid on account also covers the visit.
  const piastres = Math.min(outstanding, Math.max(ledger.balancePiastres, 0))
  if (unpaid === undefined || piastres === 0) return { state: "paid" }
  return {
    state: "due",
    piastres,
    chargeId: unpaid.id,
    chargePiastres: Math.min(unpaid.outstandingPiastres, piastres),
  }
}

// The ledger is the same cache entry as page 1 of the patient's billing page.
// The patient's visits are read only when a fee sits on another visit, which
// may have been cancelled or missed.
function useLedger(clinicId: string, patientId: string, visitId: string) {
  const ledger = useQuery({
    queryKey: ["billing", clinicId, "ledger", patientId, 1],
    queryFn: ({ signal }) =>
      limit(() => getLedger(clinicId, patientId, 1, signal)),
  })
  const elsewhere =
    ledger.data?.charges.some(
      (charge) =>
        !charge.voided &&
        charge.appointmentId !== null &&
        charge.appointmentId !== visitId,
    ) ?? false
  const visits = useQuery({
    queryKey: patientVisitsKey(clinicId, patientId),
    queryFn: ({ signal }) =>
      limit(() => getPatientVisits(clinicId, patientId, signal)),
    enabled: elsewhere,
  })
  // A kept answer may miss a cancellation made since, so wait for a fresh one.
  const waiting = elsewhere && !visits.isFetchedAfterMount
  const error = ledger.error ?? (elsewhere ? visits.error : null)
  const refetch = () => {
    void ledger.refetch()
    if (elsewhere) void visits.refetch()
  }
  if (error !== null && !waiting) {
    return { state: "failed", error, refetch } as const
  }
  if (
    ledger.data === undefined ||
    waiting ||
    (elsewhere && visits.data === undefined)
  ) {
    return { state: "loading", refetch } as const
  }
  const closedVisits = new Set(visits.data?.closedIds)
  const data = { ...ledger.data, closedVisits }
  return { state: "ready", data, refetch } as const
}

type CardProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointment: Appointment
}

function AccountLink({
  locale,
  patientId,
}: {
  readonly locale: Locale
  readonly patientId: string
}) {
  return (
    <a
      className="inline-flex min-h-11 items-center underline"
      href={`/reception/patients/${patientId}/billing`}
    >
      {billingT(locale, "openAccount")}
    </a>
  )
}

// Never says "paid" until the ledger has answered.
export function VisitDueTag({ locale, clinicId, appointment }: CardProps) {
  const t = (key: Key) => billingT(locale, key)
  const ledger = useLedger(clinicId, appointment.patientId, appointment.id)
  if (ledger.state === "loading") return <Tag>{t("loadingDue")}</Tag>
  if (ledger.state === "failed")
    return <Tag tone="danger">{t("dueFailed")}</Tag>
  const due = visitDue(ledger.data, appointment)
  if (due.state === "paid") return <Tag tone="good">{t("paid")}</Tag>
  if (due.state === "due") {
    return (
      <Tag tone="waiting">
        {t("due")} <bdi dir="ltr">{formatEgp(due.piastres, locale)}</bdi>
      </Tag>
    )
  }
  if (due.state === "unlinked") {
    return <Tag tone="waiting">{t("unlinkedFee")}</Tag>
  }
  return <Tag>{t(due.state === "noCharge" ? "noFee" : "seeLedger")}</Tag>
}

function VisitDueAction({
  locale,
  clinicId,
  appointment,
  onCollect,
}: CardProps & { readonly onCollect: () => void }) {
  const t = (key: Key) => billingT(locale, key)
  const ledger = useLedger(clinicId, appointment.patientId, appointment.id)
  if (ledger.state === "loading") return null
  if (ledger.state === "failed") {
    return (
      <Button variant="secondary" onClick={ledger.refetch}>
        {t("retry")}
      </Button>
    )
  }
  const { state } = visitDue(ledger.data, appointment)
  if (state === "unlinked" || state === "unknown") {
    return <AccountLink locale={locale} patientId={appointment.patientId} />
  }
  return state === "due" || state === "noCharge" ? (
    <Button onClick={onCollect}>{t("collect")}</Button>
  ) : null
}

// The fee first, when the visit has none; then the same payment as quick pay.
function VisitPayment({
  locale,
  clinicId,
  appointment,
  controller,
}: CardProps & { readonly controller: QuickPayController }) {
  const t = (key: Key) => billingT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const ledger = useLedger(clinicId, appointment.patientId, appointment.id)
  const services = useServiceNames(clinicId)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const filled = useRef(false)
  const due =
    ledger.state === "ready" ? visitDue(ledger.data, appointment) : undefined
  const chargeId = due?.state === "due" ? due.chargeId : null
  const amount = due?.state === "due" ? due.chargePiastres : 0

  // Offers what the visit still needs, once, and never over typed text.
  useEffect(() => {
    if (filled.current || chargeId === null) return
    filled.current = true
    if (controller.draft().amount !== "") return
    controller.edit({ chargeId, amount: piastresToInput(amount) })
    rerender()
  }, [chargeId, amount, controller])

  if (ledger.state === "loading") {
    return <Loading label={base("services.loading")} />
  }
  if (ledger.state === "failed") {
    return (
      <ErrorState
        title={t("dueFailed")}
        detail={base(billingErrorKey(ledger.error))}
        retryLabel={t("retry")}
        onRetry={ledger.refetch}
      />
    )
  }
  // Charging here again could take the same fee twice.
  if (due?.state === "unlinked") {
    return (
      <div role="status" className="space-y-2">
        <p>{t("unlinkedCheck")}</p>
        <FeeList
          locale={locale}
          charges={due.charges}
          services={services.data?.data ?? []}
        />
        <AccountLink locale={locale} patientId={appointment.patientId} />
      </div>
    )
  }
  return (
    <div className="space-y-4">
      {due?.state === "noCharge" ? (
        <ChargeForm
          locale={locale}
          clinicId={clinicId}
          patientId={appointment.patientId}
          mintKey={defaultMintKey}
          appointmentId={appointment.id}
          ledger={ledger.data}
          initialServiceId={appointment.serviceId}
          onSaved={() => undefined}
        />
      ) : null}
      {due?.state === "noCharge" && ledger.data.balancePiastres <= 0 ? null : (
        <QuickPayPatient
          locale={locale}
          clinicId={clinicId}
          patientId={appointment.patientId}
          controller={controller}
          onChange={rerender}
          printWindow={{ print: () => globalThis.print() }}
        />
      )}
    </div>
  )
}

// What a finished visit's card shows, and the dialog that collects it. A role
// that cannot read billing gets neither, and sends no billing request.
export function useVisitPayments(locale: Locale, clinicId: string, role: Role) {
  const [open, setOpen] = useState<Appointment | null>(null)
  // One controller per visit, so a retry after closing keeps its request key.
  const controllers = useRef(new Map<string, QuickPayController>())

  function controllerFor(appointment: Appointment): QuickPayController {
    const existing = controllers.current.get(appointment.id)
    if (existing !== undefined) return existing
    const controller = createQuickPayController({
      clinicId,
      patientId: appointment.patientId,
      post: createPayment,
      mintKey: defaultMintKey,
    })
    controller.edit({ branchId: appointment.branchId })
    controllers.current.set(appointment.id, controller)
    return controller
  }

  if (!canReadBilling(role)) return { doneExtra: undefined, dialog: null }
  const canCollect = canWriteBilling(role)
  return {
    doneExtra: (appointment: Appointment) => ({
      tags: (
        <VisitDueTag
          locale={locale}
          clinicId={clinicId}
          appointment={appointment}
        />
      ),
      action: canCollect ? (
        <VisitDueAction
          locale={locale}
          clinicId={clinicId}
          appointment={appointment}
          onCollect={() => setOpen(appointment)}
        />
      ) : undefined,
    }),
    dialog:
      open === null ? null : (
        <Dialog
          open
          onOpenChange={() => {
            setOpen(null)
            focusCard(open.id)
          }}
          title={`${billingT(locale, "collect")}: ${open.patientName}`}
          description={billingT(locale, "collectHint")}
          closeLabel={translate(locale, "ui.close")}
        >
          <VisitPayment
            locale={locale}
            clinicId={clinicId}
            appointment={open}
            controller={controllerFor(open)}
          />
        </Dialog>
      ),
  }
}
