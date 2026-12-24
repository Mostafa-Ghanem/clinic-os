import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import type { Appointment } from "@clinic-os/shared/appointments"
import type {
  ChargeDto,
  Ledger,
  PaymentCreate,
  PaymentDto,
  Receipt as ReceiptDto,
} from "@clinic-os/shared/billing"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { Tag } from "@clinic-os/ui/tag"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react"
import {
  ApiError,
  formatCairoDateTime,
  formatCairoTime,
  formatEgp,
  parseEgp,
} from "../../lib/client.ts"
import { ReviewGuard } from "../../lib/review-guard.tsx"
import calendarAr from "../scheduling/calendar/ar.json" with { type: "json" }
import calendarEn from "../scheduling/calendar/en.json" with { type: "json" }
import {
  focusAfterClose,
  focusFirstField,
  focusHere,
} from "../scheduling/reception/focus.ts"
import { getPatientToday, patientTodayKey } from "../visits/appointment.tsx"
import {
  createCharge,
  createPayment,
  getChargeServices,
  getLedger,
  getOpenCashbox,
  getProfile,
  getReceipt,
  type RefundDto,
  refundPayment,
  type VoidDto,
  voidCharge,
} from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import { getPatientVisits, patientVisitsKey } from "./coming-visits.ts"
import enMessages from "./en.json" with { type: "json" }
import {
  checkFee,
  defaultVisit,
  type FeeLedger,
  NO_VISIT,
  visitTarget,
} from "./fee-rule.ts"

const billingT = featureTranslator(arMessages, enMessages)
export type BillingKey = keyof typeof arMessages
const calendarT = featureTranslator(calendarAr, calendarEn)

export type BillingMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type PrintWindow = { readonly print: () => void }

export type PatientBillingProps = {
  readonly locale: Locale
  // Null means no signed-in staff session: nothing is requested.
  readonly membership: BillingMembership | null
  readonly clinicId: string
  readonly patientId: string
  readonly printWindow?: PrintWindow | undefined
  // Inside the patient file the patient's name is the main heading.
  readonly inFile?: boolean | undefined
  // Injected so tests can supply fixed request keys.
  readonly mintKey?: (() => string) | undefined
}

export function canReadBilling(role: Role): boolean {
  return hasPermission(role, "billing:read")
}

export function canWriteBilling(role: Role): boolean {
  return hasPermission(role, "billing:write")
}

// Corrections are for owner and accountant only, whatever else the role holds.
export function canCorrectBilling(role: Role): boolean {
  return role === "owner" || role === "accountant"
}

export function netOf(pricePiastres: number, discountPiastres: number): number {
  return pricePiastres - discountPiastres
}

// Null when the text is not a valid EGP amount (1.234 is invalid).
export function parseAmount(text: string): number | null {
  return parseEgp(text)
}

// Plain decimal text for the amount field, so the shortcut round-trips through parseEgp.
export function piastresToInput(piastres: number): string {
  const whole = Math.trunc(piastres / 100)
  const fraction = String(piastres % 100).padStart(2, "0")
  return `${whole}.${fraction}`
}

export type IntentKey = { readonly key: string; readonly signature: string }

// A stable key per intent: retries of the same payload reuse it, and a changed
// payload gets a fresh key.
export function nextIntentKey(
  current: IntentKey | null,
  signature: string,
  mint: () => string,
): IntentKey {
  if (current !== null && current.signature === signature) return current
  return { key: mint(), signature }
}

export function defaultMintKey(): string {
  return crypto.randomUUID()
}

export function billingErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export function billingErrorText(error: unknown, locale: Locale): string {
  return error instanceof ApiError &&
    error.details?.some((detail) => detail.code === "exceeds_outstanding")
    ? billingT(locale, "exceedsOutstanding")
    : translate(locale, billingErrorKey(error))
}

function invalidateBilling(queryClient: QueryClient, clinicId: string) {
  void queryClient.invalidateQueries({ queryKey: ["billing", clinicId] })
  void queryClient.invalidateQueries({ queryKey: ["cashbox", clinicId] })
}

export function methodLabelKey(method: PaymentDto["method"]): BillingKey {
  return method
}

type NamedService = {
  readonly id: string
  readonly nameAr: string
  readonly nameEn?: string | null | undefined
}

function serviceName(
  serviceId: string,
  services: readonly NamedService[],
  locale: Locale,
): string {
  const found = services.find((service) => service.id === serviceId)
  if (found === undefined) return billingT(locale, "charge")
  return locale === "en" ? (found.nameEn ?? found.nameAr) : found.nameAr
}

// What tells one charge from another of the same price.
export function chargeTitle(
  charge: ChargeDto,
  services: readonly NamedService[],
  locale: Locale,
): string {
  return [
    serviceName(charge.serviceId, services, locale),
    formatCairoDateTime(charge.createdAt, locale),
    formatEgp(charge.netPiastres, locale),
  ].join(" · ")
}

// The charge or payment a void or refund is about.
export function CorrectionFacts({
  locale,
  services,
  charge,
  payment,
}: {
  readonly locale: Locale
  readonly services: readonly NamedService[]
  readonly charge?: ChargeDto | undefined
  readonly payment?: PaymentDto | undefined
}) {
  const t = (key: BillingKey) => billingT(locale, key)
  const facts: [BillingKey, string][] = [
    [
      "service",
      charge === undefined
        ? t(
            payment?.chargeId === null || payment === undefined
              ? "unapplied"
              : "charge",
          )
        : serviceName(charge.serviceId, services, locale),
    ],
  ]
  const at = payment?.createdAt ?? charge?.createdAt
  if (at !== undefined) facts.push(["date", formatCairoDateTime(at, locale)])
  const piastres = payment?.amountPiastres ?? charge?.netPiastres
  if (piastres !== undefined) {
    facts.push(["amount", formatEgp(piastres, locale)])
  }
  if (payment !== undefined) facts.push(["receiptNo", payment.receiptNo])
  return (
    <dl className="space-y-1 rounded-lg bg-sunken p-3">
      {facts.map(([key, value]) => (
        <div key={key} className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-muted">{t(key)}</dt>
          <dd className="font-semibold">
            <bdi>{value}</bdi>
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function useServiceNames(clinicId: string, enabled = true) {
  return useQuery({
    queryKey: ["billing", clinicId, "services"],
    queryFn: ({ signal }) => getChargeServices(clinicId, signal),
    enabled,
  })
}

// ---- receipt -------------------------------------------------------------

export type ReceiptPrintProps = {
  readonly locale: Locale
  readonly clinicName: string
  readonly branch: {
    readonly name: string
    readonly address: string | null
    readonly phone: string | null
  } | null
  readonly receipt: ReceiptDto
  readonly onPrint: () => void
}

// Printable receipt. App chrome is hidden in print; the payment reference is never printed.
export function ReceiptPrint({
  locale,
  clinicName,
  branch,
  receipt,
  onPrint,
}: ReceiptPrintProps) {
  const t = (key: BillingKey) => billingT(locale, key)
  const payment = receipt.payment
  return (
    <>
      <style>{`
        @media print {
          body *:not(:has(.receipt)):not(.receipt):not(.receipt *) {
            display: none !important;
          }
          html, body, body *:has(.receipt) {
            height: auto !important;
            min-height: 0 !important;
            margin: 0 !important;
            padding: 0 !important;
          }
          body * { visibility: hidden !important; }
          .receipt, .receipt * { visibility: visible !important; }
          .receipt { position: fixed; inset: 0; margin: 0 auto; width: 100%; }
        }
      `}</style>
      <section
        className="receipt mx-auto max-w-sm space-y-3 border border-line bg-surface p-4 text-start print:border-0 print:p-0"
        lang={locale}
        dir={direction(locale)}
      >
        <header className="space-y-1 text-center">
          <p className="text-lg font-semibold">{clinicName}</p>
          {branch === null ? null : (
            <>
              <p>{branch.name}</p>
              {branch.address === null ? null : <p>{branch.address}</p>}
              {branch.phone === null ? null : <p dir="ltr">{branch.phone}</p>}
            </>
          )}
        </header>
        <h2 className="text-center font-semibold">{t("receipt")}</h2>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between gap-2">
            <dt>{t("receiptNo")}</dt>
            <dd dir="ltr">{payment.receiptNo}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("dateTime")}</dt>
            <dd dir="auto">{formatCairoDateTime(payment.createdAt, locale)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("patient")}</dt>
            <dd>{receipt.patientName}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("service")}</dt>
            <dd>{receipt.serviceNameAr ?? t("unapplied")}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("method")}</dt>
            <dd>{t(methodLabelKey(payment.method))}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("amount")}</dt>
            <dd dir="ltr">{formatEgp(payment.amountPiastres, locale)}</dd>
          </div>
          <div className="flex justify-between gap-2">
            <dt>{t("refunded")}</dt>
            <dd dir="ltr">{formatEgp(payment.refundedPiastres, locale)}</dd>
          </div>
        </dl>
        <div className="print:hidden">
          <Button variant="secondary" onClick={onPrint}>
            {t("print")}
          </Button>
        </div>
      </section>
    </>
  )
}

export type ReceiptProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly paymentId: string
  readonly printWindow: PrintWindow
}

export function Receipt({
  locale,
  clinicId,
  patientId,
  paymentId,
  printWindow,
}: ReceiptProps) {
  const receiptQuery = useQuery({
    queryKey: ["billing", clinicId, "receipt", patientId, paymentId],
    queryFn: ({ signal }) => getReceipt(clinicId, patientId, paymentId, signal),
  })
  const profileQuery = useQuery({
    queryKey: ["billing", clinicId, "profile"],
    queryFn: ({ signal }) => getProfile(clinicId, signal),
  })
  const base = (key: TranslationKey) => translate(locale, key)

  if (receiptQuery.isPending || profileQuery.isPending) {
    return <p role="status">{base("services.loading")}</p>
  }
  if (receiptQuery.isError || profileQuery.isError) {
    return (
      <p role="alert">
        {base(billingErrorKey(receiptQuery.error ?? profileQuery.error))}
      </p>
    )
  }
  const profile: ClinicProfile = profileQuery.data
  const branch =
    profile.branches.find((b) => b.id === receiptQuery.data.payment.branchId) ??
    null
  return (
    <ReceiptPrint
      locale={locale}
      clinicName={profile.clinic.name}
      branch={branch}
      receipt={receiptQuery.data}
      onPrint={() => printWindow.print()}
    />
  )
}

// ---- forms ---------------------------------------------------------------

type FormCommon = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly mintKey: () => string
}

function FailureNotice({
  locale,
  error,
}: {
  readonly locale: Locale
  readonly error: unknown
}) {
  return (
    <p role="alert" className="text-sm text-danger">
      {billingErrorText(error, locale)}
    </p>
  )
}

// The fees staff are asked to look at.
export function FeeList({
  locale,
  charges,
  services,
}: {
  readonly locale: Locale
  readonly charges: readonly ChargeDto[]
  readonly services: readonly NamedService[]
}) {
  return (
    <ul className="space-y-1">
      {charges.map((charge) => (
        <li key={charge.id}>
          <bdi>{chargeTitle(charge, services, locale)}</bdi>
        </li>
      ))}
    </ul>
  )
}

// The button says what it will record, and how much once that is known.
export function ChargeLabel({
  locale,
  piastres,
}: {
  readonly locale: Locale
  readonly piastres: number | null
}) {
  if (piastres === null || piastres <= 0) {
    return billingT(locale, "recordCharge")
  }
  return (
    <>
      {billingT(locale, "recordChargeOf")}
      <bdi dir="ltr">{formatEgp(piastres, locale)}</bdi>
    </>
  )
}

// Today's visits a fee can belong to, earliest first.
export function chargeableVisits(today: readonly Appointment[]): Appointment[] {
  return today
    .filter((row) => row.status !== "cancelled" && row.status !== "no_show")
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
}

export type VisitChoices =
  | { readonly state: "loading" | "failed" }
  | {
      readonly state: "ready"
      // Today's visits, then any still to come.
      readonly rows: readonly Appointment[]
      readonly coming: readonly Appointment[]
      readonly comingFailed?: boolean | undefined
    }

export function ChargeForm({
  locale,
  clinicId,
  patientId,
  mintKey,
  onSaved,
  appointmentId = null,
  initialServiceId = "",
  visits,
  ledger,
}: FormCommon & {
  readonly onSaved: () => void
  // Set when the fee belongs to one visit.
  readonly appointmentId?: string | null | undefined
  readonly initialServiceId?: string | undefined
  // Set on the billing tab, where staff choose the visit.
  readonly visits?: VisitChoices | undefined
  // The newest ledger page; nothing is recorded until it has been read.
  readonly ledger: FeeLedger | undefined
}) {
  const queryClient = useQueryClient()
  const t = (key: BillingKey) => billingT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const [typedServiceId, setServiceId] = useState(initialServiceId)
  // Null follows the default until staff choose.
  const [chosenVisit, setVisit] = useState<string | null>(null)
  const ready = visits?.state === "ready" ? visits : null
  const today = ready === null ? [] : chargeableVisits(ready.rows)
  const coming = ready === null ? [] : chargeableVisits(ready.coming)
  const rows = [...today, ...coming]
  const visitValue =
    rows.length === 0
      ? NO_VISIT
      : (chosenVisit ??
        (ledger === undefined ? "" : defaultVisit(today, coming, ledger)))
  const visit = rows.find((row) => row.id === visitValue)
  const serviceId = typedServiceId || (visit?.serviceId ?? "")
  // The server only links a charge for the service the visit was booked for.
  const linkedVisitId = visit?.serviceId === serviceId ? visit.id : null
  const chargeAppointmentId = appointmentId ?? linkedVisitId
  const day = cairoDate(visit?.startsAt ?? new Date().toISOString())
  const target = { appointmentId: chargeAppointmentId, serviceId, day }
  const check =
    ledger === undefined || serviceId === "" ? null : checkFee(ledger, target)
  // Where a fee may exist already, staff say this is a new one, for this choice.
  const signature = `${chargeAppointmentId ?? ""}|${serviceId}`
  const [confirmedNew, setConfirmedNew] = useState<string | null>(null)
  const doubtful = check?.state === "unlinked" || check?.state === "unknown"
  const blocked =
    ledger === undefined ||
    visits?.state === "loading" ||
    visitValue === "" ||
    check?.state === "recorded" ||
    (doubtful && confirmedNew !== signature)
  const [discount, setDiscount] = useState("")
  // What was just recorded, until staff start the next one.
  const [recorded, setRecorded] = useState<number | null>(null)
  const intent = useRef<IntentKey | null>(null)
  const inFlight = useRef(false)

  const servicesQuery = useQuery({
    queryKey: ["billing", clinicId, "services"],
    queryFn: ({ signal }) => getChargeServices(clinicId, signal),
  })
  const service = servicesQuery.data?.data.find((s) => s.id === serviceId)
  const discountPiastres = discount.trim() === "" ? 0 : parseAmount(discount)
  const discountOk =
    discountPiastres !== null &&
    (service === undefined || discountPiastres <= service.pricePiastres)
  const net =
    service !== undefined && discountPiastres !== null && discountOk
      ? netOf(service.pricePiastres, discountPiastres)
      : null

  const save = useMutation({
    mutationFn: (body: {
      serviceId: string
      appointmentId: string | null
      discountPiastres: number
      requestKey: string
    }) => createCharge(clinicId, patientId, body),
    onSuccess: (charge) => {
      intent.current = null
      setRecorded(charge.netPiastres)
      setServiceId("")
      // The next visit is chosen by hand, so a second press records nothing.
      setVisit("")
      setConfirmedNew(null)
      setDiscount("")
      invalidateBilling(queryClient, clinicId)
      onSaved()
    },
    onError: () => {
      invalidateBilling(queryClient, clinicId)
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      inFlight.current ||
      blocked ||
      service === undefined ||
      discountPiastres === null ||
      !discountOk
    )
      return
    const signature = JSON.stringify({
      serviceId: service.id,
      appointmentId: chargeAppointmentId,
      discountPiastres,
    })
    intent.current = nextIntentKey(intent.current, signature, mintKey)
    inFlight.current = true
    save.mutate({
      serviceId: service.id,
      appointmentId: chargeAppointmentId,
      discountPiastres,
      requestKey: intent.current.key,
    })
  }

  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <h3 className="text-lg font-semibold sm:col-span-2">{t("newCharge")}</h3>
      {rows.length === 0 ? null : (
        <div className="sm:col-span-2">
          <Select
            label={t("visit")}
            chooseLabel={t("chooseVisit")}
            options={[
              ...rows.map((row) => ({
                value: row.id,
                label: [
                  cairoDate(row.startsAt) ===
                  cairoDate(new Date().toISOString())
                    ? formatCairoTime(row.startsAt, locale)
                    : formatCairoDateTime(row.startsAt, locale),
                  servicesQuery.data?.data.find((s) => s.id === row.serviceId)
                    ?.nameAr,
                  calendarT(locale, row.status),
                  ledger !== undefined &&
                  checkFee(ledger, visitTarget(row)).state === "recorded"
                    ? t("feeRecorded")
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(" · "),
              })),
              { value: NO_VISIT, label: t("noVisit") },
            ]}
            value={visitValue}
            onChange={(event) => {
              setRecorded(null)
              setVisit(event.target.value)
              setServiceId("")
            }}
          />
        </div>
      )}
      {ready?.comingFailed ? (
        <p role="alert" className="text-sm text-warn sm:col-span-2">
          {t("comingFailed")}
        </p>
      ) : null}
      {visits?.state === "failed" ? (
        <p role="alert" className="text-sm text-warn sm:col-span-2">
          {t("visitsFailed")}
        </p>
      ) : null}
      {visit !== undefined && linkedVisitId === null ? (
        <p role="status" className="text-sm text-warn sm:col-span-2">
          {t("visitOtherService")}
        </p>
      ) : null}
      <Select
        label={t("service")}
        chooseLabel={base("ui.choose")}
        options={(servicesQuery.data?.data ?? []).map((s) => ({
          value: s.id,
          label: s.nameAr,
        }))}
        value={serviceId}
        onChange={(event) => {
          setRecorded(null)
          setServiceId(event.target.value)
        }}
      />
      <Input
        label={t("discount")}
        inputMode="decimal"
        value={discount}
        onChange={(event) => setDiscount(event.target.value)}
      />
      <p className="text-sm sm:col-span-2">
        {service === undefined ? null : (
          <>
            <span dir="ltr">{formatEgp(service.pricePiastres, locale)}</span>
            {" → "}
            {t("net")}:{" "}
            <span dir="ltr">{net === null ? "—" : formatEgp(net, locale)}</span>
          </>
        )}
      </p>
      {discountPiastres === null || (service !== undefined && !discountOk) ? (
        <p role="alert" className="text-sm text-danger sm:col-span-2">
          {service !== undefined && discountPiastres !== null
            ? t("discountTooHigh")
            : t("invalidAmount")}
        </p>
      ) : null}
      {recorded === null ? null : (
        <p
          role="status"
          className="rounded-lg bg-ok-soft px-3 py-2 text-ok sm:col-span-2"
        >
          {t("chargeDone")} <bdi dir="ltr">{formatEgp(recorded, locale)}</bdi>
        </p>
      )}
      {check?.state === "recorded" ? (
        <div role="status" className="space-y-1 text-warn sm:col-span-2">
          <p>{t("visitRecorded")}</p>
          <FeeList
            locale={locale}
            charges={check.charges}
            services={servicesQuery.data?.data ?? []}
          />
        </div>
      ) : null}
      {doubtful ? (
        <div className="space-y-2 rounded-lg border border-warn bg-warn-soft p-3 text-warn sm:col-span-2">
          <p role="alert">
            {t(check.state === "unlinked" ? "unlinkedCheck" : "olderUnknown")}
          </p>
          {check.state === "unlinked" ? (
            <FeeList
              locale={locale}
              charges={check.charges}
              services={servicesQuery.data?.data ?? []}
            />
          ) : null}
          <label className="flex min-h-11 items-center gap-2 font-semibold">
            <input
              type="checkbox"
              className="size-6 shrink-0"
              checked={confirmedNew === signature}
              onChange={(event) =>
                setConfirmedNew(event.target.checked ? signature : null)
              }
            />
            {t("newFeeConfirm")}
          </label>
        </div>
      ) : null}
      {save.isError ? (
        <div className="sm:col-span-2">
          <FailureNotice locale={locale} error={save.error} />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <Button
          type="submit"
          disabled={save.isPending || net === null || blocked}
        >
          <ChargeLabel locale={locale} piastres={net} />
        </Button>
      </div>
    </form>
  )
}

export function PaymentForm({
  locale,
  clinicId,
  patientId,
  mintKey,
  profile,
  ledger,
  onSaved,
}: FormCommon & {
  readonly profile: ClinicProfile
  readonly ledger: Ledger
  readonly onSaved: () => void
}) {
  const queryClient = useQueryClient()
  const t = (key: BillingKey) => billingT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const [branchId, setBranchId] = useState(
    profile.branches.length === 1 ? (profile.branches[0]?.id ?? "") : "",
  )
  const [method, setMethod] = useState<PaymentDto["method"]>("cash")
  const [amount, setAmount] = useState("")
  const [chargeId, setChargeId] = useState("")
  const [reference, setReference] = useState("")
  const intent = useRef<IntentKey | null>(null)
  const inFlight = useRef(false)

  const services = useServiceNames(clinicId).data?.data ?? []
  const amountPiastres = parseAmount(amount)
  const isCash = method === "cash"
  // Cash needs the actor's own open drawer for the chosen branch.
  const boxQuery = useQuery({
    queryKey: ["billing", clinicId, "cashbox", branchId],
    queryFn: ({ signal }) => getOpenCashbox(clinicId, branchId, signal),
    enabled: isCash && branchId !== "",
  })
  const cashboxId = isCash ? (boxQuery.data?.id ?? null) : null

  // The server computes outstandingPiastres over all payments, not this page.
  const openCharges = ledger.charges.filter((c) => c.outstandingPiastres > 0)
  const selectedCharge = openCharges.find((c) => c.id === chargeId)
  const outstanding =
    selectedCharge === undefined ? 0 : selectedCharge.outstandingPiastres

  const canSubmit =
    amountPiastres !== null &&
    amountPiastres > 0 &&
    branchId !== "" &&
    (!isCash || cashboxId !== null)

  const save = useMutation({
    mutationFn: (body: PaymentCreate) =>
      createPayment(clinicId, patientId, body),
    onSuccess: () => {
      intent.current = null
      setAmount("")
      setChargeId("")
      setReference("")
      invalidateBilling(queryClient, clinicId)
      onSaved()
    },
    onError: () => {
      invalidateBilling(queryClient, clinicId)
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || !canSubmit || amountPiastres === null) return
    const body = {
      branchId,
      chargeId: chargeId === "" ? null : chargeId,
      amountPiastres,
      method,
      reference: reference.trim() === "" ? null : reference.trim(),
      cashboxId,
    }
    intent.current = nextIntentKey(
      intent.current,
      JSON.stringify(body),
      mintKey,
    )
    inFlight.current = true
    save.mutate({ ...body, requestKey: intent.current.key })
  }

  return (
    <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
      <h3 className="text-lg font-semibold sm:col-span-2">{t("payment")}</h3>
      <Select
        label={t("branch")}
        chooseLabel={base("ui.choose")}
        options={profile.branches.map((b) => ({ value: b.id, label: b.name }))}
        value={branchId}
        onChange={(event) => setBranchId(event.target.value)}
      />
      <Select
        label={t("method")}
        options={(
          ["cash", "card", "transfer", "wallet", "instapay"] as const
        ).map((m) => ({
          value: m,
          label: t(m),
        }))}
        value={method}
        onChange={(event) =>
          setMethod(event.target.value as PaymentDto["method"])
        }
      />
      <Select
        label={t("charge")}
        chooseLabel={t("unapplied")}
        options={openCharges.map((c) => ({
          value: c.id,
          label: `${chargeTitle(c, services, locale)} — ${t("outstanding")}: ${formatEgp(c.outstandingPiastres, locale)}`,
        }))}
        value={chargeId}
        onChange={(event) => setChargeId(event.target.value)}
      />
      <div className="space-y-2">
        <Input
          label={t("amount")}
          inputMode="decimal"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
        {selectedCharge === undefined ? null : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => setAmount(piastresToInput(outstanding))}
          >
            {t("useOutstanding")}
          </Button>
        )}
      </div>
      {isCash ? null : (
        <Input
          label={t("reference")}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
        />
      )}
      {isCash && branchId !== "" && boxQuery.data === null ? (
        <p role="status" className="sm:col-span-2">
          <a
            className="inline-flex min-h-11 items-center underline"
            href={`/reception/clinics/${clinicId}/cashbox`}
          >
            {t("openCashbox")}
          </a>
        </p>
      ) : null}
      {amount.trim() !== "" && amountPiastres === null ? (
        <p role="alert" className="text-sm text-danger sm:col-span-2">
          {t("invalidAmount")}
        </p>
      ) : null}
      {save.isError ? (
        <div className="sm:col-span-2">
          <FailureNotice locale={locale} error={save.error} />
        </div>
      ) : null}
      <div className="sm:col-span-2">
        <Button type="submit" disabled={!canSubmit || save.isPending}>
          <PaymentLabel locale={locale} piastres={amountPiastres} />
        </Button>
      </div>
    </form>
  )
}

// The button that takes money says what it will record.
export function PaymentLabel({
  locale,
  piastres,
}: {
  readonly locale: Locale
  readonly piastres: number | null
}) {
  if (piastres === null || piastres <= 0) {
    return billingT(locale, "recordPayment")
  }
  return (
    <>
      {billingT(locale, "recordPaymentOf")}
      <bdi dir="ltr">{formatEgp(piastres, locale)}</bdi>
    </>
  )
}

// Two steps: the review shows the amount, then the confirm button sends it.
export function CorrectionPanel({
  locale,
  clinicId,
  patientId,
  mintKey,
  target,
  onSaved,
  facts,
}: FormCommon & {
  // What is being corrected, shown from the first step to the last.
  readonly facts?: ReactNode
  readonly target:
    | { readonly kind: "refund"; readonly payment: PaymentDto }
    | { readonly kind: "void"; readonly charge: ChargeDto }
  // The refunded amount, or null for a void.
  readonly onSaved: (refundedPiastres: number | null) => void
}) {
  const queryClient = useQueryClient()
  const t = (key: BillingKey) => billingT(locale, key)
  const [reason, setReason] = useState("")
  // Part of it refunded already: the next amount is typed, never offered.
  const [amount, setAmount] = useState(
    target.kind === "refund" && target.payment.refundedPiastres === 0
      ? piastresToInput(target.payment.amountPiastres)
      : "",
  )
  const [reviewing, setReviewing] = useState(false)
  const intent = useRef<IntentKey | null>(null)
  const inFlight = useRef(false)
  const refundAmount = target.kind === "refund" ? parseAmount(amount) : null
  // Asked of the server each time: an earlier refund may have gone through
  // although its answer never arrived.
  const paymentId = target.kind === "refund" ? target.payment.id : ""
  const latest = useQuery({
    queryKey: ["billing", clinicId, "refund-check", patientId, paymentId],
    queryFn: ({ signal }) => getReceipt(clinicId, patientId, paymentId, signal),
    enabled: target.kind === "refund",
    staleTime: 0,
    gcTime: 0,
  })
  const known =
    target.kind !== "refund" ||
    (latest.data !== undefined && !latest.isFetching && !latest.isError)
  const refunded =
    target.kind === "refund"
      ? (latest.data?.payment.refundedPiastres ??
        target.payment.refundedPiastres)
      : 0
  const remaining =
    target.kind === "refund" ? target.payment.amountPiastres - refunded : 0
  const [unanswered, setUnanswered] = useState(false)
  const shownRefunded = useRef(
    target.kind === "refund" ? target.payment.refundedPiastres : 0,
  )
  useEffect(() => {
    if (refunded === shownRefunded.current) return
    shownRefunded.current = refunded
    setAmount("")
    setReviewing(false)
  }, [refunded])
  const refundValid =
    known &&
    refundAmount !== null &&
    refundAmount > 0 &&
    refundAmount <= remaining
  const reasonText = reason.trim()

  // A cash refund needs the actor's open drawer in the original branch.
  const originBranch = target.kind === "refund" ? target.payment.branchId : null
  const boxQuery = useQuery({
    queryKey: ["billing", clinicId, "cashbox", originBranch],
    queryFn: ({ signal }) =>
      getOpenCashbox(clinicId, originBranch ?? "", signal),
    enabled: target.kind === "refund" && target.payment.method === "cash",
  })
  const cashboxId =
    target.kind === "refund" && target.payment.method === "cash"
      ? (boxQuery.data?.id ?? null)
      : null
  const refundReady =
    target.kind !== "refund" ||
    target.payment.method !== "cash" ||
    cashboxId !== null

  const save = useMutation({
    mutationFn: (requestKey: string): Promise<RefundDto | VoidDto> => {
      if (target.kind === "refund") {
        return refundPayment(clinicId, patientId, target.payment.id, {
          amountPiastres: refundAmount ?? 0,
          reason: reasonText,
          cashboxId,
          requestKey,
        })
      }
      return voidCharge(clinicId, patientId, target.charge.id, {
        reason: reasonText,
        requestKey,
      })
    },
    onSuccess: () => {
      intent.current = null
      setReviewing(false)
      invalidateBilling(queryClient, clinicId)
      onSaved(target.kind === "refund" ? refundAmount : null)
    },
    onError: () => {
      invalidateBilling(queryClient, clinicId)
      if (target.kind !== "refund") return
      // Back to the start: the refunded amount is read again and looked at.
      setUnanswered(true)
      setReviewing(false)
      setAmount("")
    },
    onSettled: () => {
      inFlight.current = false
    },
  })

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inFlight.current || reasonText === "") return
    if (target.kind === "refund" && !refundValid) return
    if (!refundReady) return
    // Enter in the only field of the void form must not skip the review.
    if (!reviewing) {
      setReviewing(true)
      return
    }
    const signature = JSON.stringify({
      kind: target.kind,
      id: target.kind === "refund" ? target.payment.id : target.charge.id,
      amount: refundAmount,
      reason: reasonText,
      cashboxId,
    })
    intent.current = nextIntentKey(intent.current, signature, mintKey)
    inFlight.current = true
    save.mutate(intent.current.key)
  }

  return (
    <form ref={focusFirstField} onSubmit={confirm} className="mt-4 space-y-3">
      {facts}
      {target.kind !== "refund" ? null : latest.isError ? (
        <div role="alert" className="space-y-2 text-danger">
          <p>{t("refundCheckFailed")}</p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => void latest.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : !known ? (
        <p role="status">{t("refundChecking")}</p>
      ) : null}
      {target.kind === "refund" && refunded > 0 ? (
        <p role="status" className="font-semibold text-warn">
          {t("alreadyRefunded")}{" "}
          <bdi dir="ltr">{formatEgp(refunded, locale)}</bdi>
          {" · "}
          {t("leftToRefund")}{" "}
          <bdi dir="ltr">{formatEgp(remaining, locale)}</bdi>
        </p>
      ) : null}
      {unanswered ? (
        <p role="alert" className="text-warn">
          {t("refundUnanswered")}
        </p>
      ) : null}
      {target.kind === "refund" ? (
        <Input
          label={t("amount")}
          inputMode="decimal"
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value)
            setReviewing(false)
          }}
        />
      ) : null}
      <Input
        label={t("reason")}
        value={reason}
        onChange={(event) => {
          setReason(event.target.value)
          setReviewing(false)
        }}
      />
      {target.kind === "refund" &&
      target.payment.method === "cash" &&
      boxQuery.data === null ? (
        <p role="status">
          <a
            className="inline-flex min-h-11 items-center underline"
            href={`/reception/clinics/${clinicId}/cashbox`}
          >
            {t("openCashbox")}
          </a>
        </p>
      ) : null}
      {reviewing ? (
        <p role="status" className="text-sm">
          {target.kind === "refund"
            ? `${t("refund")}: ${formatEgp(refundAmount ?? 0, locale)} — ${reasonText}`
            : `${t("void")}: ${reasonText}`}
        </p>
      ) : null}
      {save.isError ? (
        <FailureNotice locale={locale} error={save.error} />
      ) : null}
      {reviewing ? (
        <ReviewGuard className="flex flex-wrap gap-2">
          <Button
            key="keep"
            ref={focusHere}
            variant="secondary"
            onClick={(event) => {
              event.currentTarget.form?.querySelector("input")?.focus()
              setReviewing(false)
            }}
          >
            {target.kind === "refund" ? t("keepPayment") : t("keepCharge")}
          </Button>
          <Button
            key="confirm"
            type="submit"
            variant="danger"
            disabled={save.isPending}
          >
            {target.kind === "refund" ? t("confirmRefund") : t("confirmVoid")}
          </Button>
        </ReviewGuard>
      ) : (
        <Button
          type="button"
          variant="danger"
          disabled={
            reasonText === "" ||
            (target.kind === "refund" && !refundValid) ||
            !refundReady
          }
          onClick={() => setReviewing(true)}
        >
          {target.kind === "refund" ? t("refund") : t("void")}
        </Button>
      )}
    </form>
  )
}

// ---- page ----------------------------------------------------------------

const PAGE_SIZE = 20

// One labelled amount or number; digits read left to right.
function Figure({
  label,
  children,
}: {
  readonly label: string
  readonly children: string
}) {
  return (
    <div>
      <dt className="text-sm text-muted">{label}</dt>
      <dd className="font-semibold">
        <bdi dir="ltr">{children}</bdi>
      </dd>
    </div>
  )
}

// Typed amounts and request keys belong to one patient: a new patient remounts the screen.
export function patientBillingKey(
  props: Pick<PatientBillingProps, "membership" | "clinicId" | "patientId">,
): string {
  return [
    props.membership?.clinicId ?? "none",
    props.clinicId,
    props.patientId,
  ].join("/")
}

export function PatientBilling(props: PatientBillingProps) {
  return <PatientBillingScreen key={patientBillingKey(props)} {...props} />
}

function PatientBillingScreen({
  locale,
  membership,
  clinicId,
  patientId,
  printWindow,
  mintKey,
  inFile = false,
}: PatientBillingProps) {
  const Title = inFile ? "h2" : "h1"
  const access =
    membership !== null &&
    membership.clinicId === clinicId &&
    canReadBilling(membership.role)
  const canWrite =
    access && membership !== null && canWriteBilling(membership.role)
  const canCorrect =
    canWrite && membership !== null && canCorrectBilling(membership.role)
  const [page, setPage] = useState(1)
  const [receiptFor, setReceiptFor] = useState<string | null>(null)
  const [correction, setCorrection] = useState<
    | { readonly kind: "refund"; readonly paymentId: string }
    | { readonly kind: "void"; readonly chargeId: string }
    | null
  >(null)
  const [done, setDone] = useState<string | null>(null)
  const mint = mintKey ?? defaultMintKey
  const print = printWindow ?? { print: () => globalThis.print() }
  const t = (key: BillingKey) => billingT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const ledgerQuery = useQuery({
    queryKey: ["billing", clinicId, "ledger", patientId, page],
    queryFn: ({ signal }) => getLedger(clinicId, patientId, page, signal),
    enabled: access,
  })
  const profileQuery = useQuery({
    queryKey: ["billing", clinicId, "profile"],
    queryFn: ({ signal }) => getProfile(clinicId, signal),
    enabled: canWrite,
  })
  const services = useServiceNames(clinicId, access).data?.data ?? []
  // A role that cannot read appointments records unlinked fees.
  const canReadVisits =
    canWrite &&
    membership !== null &&
    hasPermission(membership.role, "appointments:read")
  const todayQuery = useQuery({
    queryKey: patientTodayKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientToday(clinicId, patientId, signal),
    enabled: canReadVisits,
  })
  const comingQuery = useQuery({
    queryKey: patientVisitsKey(clinicId, patientId),
    queryFn: ({ signal }) => getPatientVisits(clinicId, patientId, signal),
    enabled: canReadVisits,
  })
  // The fee rule reads the newest page, whichever page is shown.
  const newestQuery = useQuery({
    queryKey: ["billing", clinicId, "ledger", patientId, 1],
    queryFn: ({ signal }) => getLedger(clinicId, patientId, 1, signal),
    enabled: canWrite,
  })
  const visits: VisitChoices | undefined = !canReadVisits
    ? undefined
    : todayQuery.data !== undefined && !comingQuery.isPending
      ? {
          state: "ready",
          rows: todayQuery.data,
          coming: comingQuery.data?.coming ?? [],
          comingFailed: comingQuery.isError,
        }
      : { state: todayQuery.isError ? "failed" : "loading" }

  // Nothing is recorded before the cancelled and missed visits are known, or
  // known to be unreadable. Without that permission there is nothing to read.
  const feeLedger =
    newestQuery.data === undefined || (canReadVisits && comingQuery.isPending)
      ? undefined
      : {
          ...newestQuery.data,
          closedVisits: !canReadVisits
            ? new Set<string>()
            : comingQuery.data === undefined
              ? null
              : new Set(comingQuery.data.closedIds),
        }

  if (!access) {
    return <p role="status">{base("errors.forbidden")}</p>
  }

  const ledger = ledgerQuery.data
  const rows = (
    <>
      <h2 className="text-lg font-semibold">
        {t("balance")}:{" "}
        <span dir="ltr">
          {ledger === undefined
            ? "—"
            : formatEgp(ledger.balancePiastres, locale)}
        </span>
      </h2>
      {ledger === undefined ? null : (
        <>
          <section className="space-y-2">
            <h3 className="font-semibold">{t("charge")}</h3>
            <ul className="space-y-2">
              {ledger.charges.map((charge) => (
                <li
                  key={charge.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2"
                >
                  <p className="w-full font-semibold">
                    {serviceName(charge.serviceId, services, locale)} ·{" "}
                    <span className="font-normal text-muted">
                      {formatCairoDateTime(charge.createdAt, locale)}
                    </span>
                  </p>
                  <dl className="flex flex-wrap gap-x-6 gap-y-1">
                    <Figure label={t("amount")}>
                      {formatEgp(charge.amountPiastres, locale)}
                    </Figure>
                    <Figure label={t("discount")}>
                      {formatEgp(charge.discountPiastres, locale)}
                    </Figure>
                    <Figure label={t("net")}>
                      {formatEgp(charge.netPiastres, locale)}
                    </Figure>
                  </dl>
                  {charge.voided ? <Tag>{t("voided")}</Tag> : null}
                  {canCorrect && !charge.voided ? (
                    <Button
                      variant="secondary"
                      data-row={`void-${charge.id}`}
                      onClick={() => {
                        setDone(null)
                        setCorrection({ kind: "void", chargeId: charge.id })
                      }}
                    >
                      {t("void")}
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>

          <section className="space-y-2">
            <h3 className="font-semibold">{t("payment")}</h3>
            <ul className="space-y-2">
              {ledger.payments.map((payment) => (
                <li
                  key={payment.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface px-4 py-2"
                >
                  <p className="w-full text-muted">
                    {formatCairoDateTime(payment.createdAt, locale)}
                  </p>
                  <dl className="flex flex-wrap gap-x-6 gap-y-1">
                    <div>
                      <dt className="text-sm text-muted">{t("method")}</dt>
                      <dd>{t(methodLabelKey(payment.method))}</dd>
                    </div>
                    <Figure label={t("amount")}>
                      {formatEgp(payment.amountPiastres, locale)}
                    </Figure>
                    <Figure label={t("refunded")}>
                      {formatEgp(payment.refundedPiastres, locale)}
                    </Figure>
                    <Figure label={t("receiptNo")}>{payment.receiptNo}</Figure>
                  </dl>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="secondary"
                      data-row={`receipt-${payment.id}`}
                      onClick={() => setReceiptFor(payment.id)}
                    >
                      {t("receipt")}
                    </Button>
                    {canCorrect &&
                    payment.amountPiastres > payment.refundedPiastres ? (
                      <Button
                        variant="secondary"
                        data-row={`refund-${payment.id}`}
                        onClick={() => {
                          setDone(null)
                          setCorrection({
                            kind: "refund",
                            paymentId: payment.id,
                          })
                        }}
                      >
                        {t("refund")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <nav className="flex items-center justify-between gap-2">
            <Button
              variant="secondary"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              {base("services.previous")}
            </Button>
            <Button
              variant="secondary"
              disabled={
                ledger.charges.length < PAGE_SIZE &&
                ledger.payments.length < PAGE_SIZE
              }
              onClick={() => setPage((p) => p + 1)}
            >
              {base("services.next")}
            </Button>
          </nav>
        </>
      )}
    </>
  )

  const correctionTarget =
    correction === null || ledger === undefined
      ? null
      : correction.kind === "refund"
        ? ledger.payments.find((p) => p.id === correction.paymentId)
        : ledger.charges.find((c) => c.id === correction.chargeId)

  return (
    <div
      // Inside the patient file it is as wide as the header above it.
      className={
        inFile
          ? "space-y-4 text-start"
          : "mx-auto max-w-4xl space-y-4 text-start"
      }
      lang={locale}
      dir={direction(locale)}
    >
      <Title
        data-billing-title=""
        tabIndex={-1}
        className="text-[1.75rem] font-semibold"
      >
        {t("title")}
      </Title>
      {done === null ? null : (
        <p role="status" className="rounded-lg bg-ok-soft px-3 py-2 text-ok">
          {done}
        </p>
      )}
      {ledgerQuery.isPending ? (
        <p role="status">{base("services.loading")}</p>
      ) : ledgerQuery.isError ? (
        <div role="alert" className="space-y-2">
          <p>{base(billingErrorKey(ledgerQuery.error))}</p>
          <Button
            variant="secondary"
            onClick={() => void ledgerQuery.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : (
        rows
      )}

      {receiptFor === null ? null : (
        <Dialog
          open
          // Escape and close give the keyboard back to the row it came from.
          onOpenChange={() => {
            setReceiptFor(null)
            focusAfterClose(`[data-row="receipt-${receiptFor}"]`)
          }}
          title={t("receipt")}
          description={t("receiptHint")}
          closeLabel={base("ui.close")}
        >
          <Receipt
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            paymentId={receiptFor}
            printWindow={print}
          />
        </Dialog>
      )}

      {correctionTarget === null ||
      correctionTarget === undefined ||
      correction === null ? null : (
        <Dialog
          open
          onOpenChange={() => {
            setCorrection(null)
            focusAfterClose(
              correction.kind === "refund"
                ? `[data-row="refund-${correction.paymentId}"]`
                : `[data-row="void-${correction.chargeId}"]`,
            )
          }}
          title={t(correction.kind === "refund" ? "refund" : "void")}
          description={t("checkFirst")}
          closeLabel={base("ui.close")}
        >
          <CorrectionPanel
            // Another row starts clean: no typed reason, amount or review carries over.
            key={
              correction.kind === "refund"
                ? correction.paymentId
                : correction.chargeId
            }
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            mintKey={mint}
            target={
              correction.kind === "refund"
                ? { kind: "refund", payment: correctionTarget as PaymentDto }
                : { kind: "void", charge: correctionTarget as ChargeDto }
            }
            facts={
              <CorrectionFacts
                locale={locale}
                services={services}
                {...(correction.kind === "refund"
                  ? {
                      payment: correctionTarget as PaymentDto,
                      charge: ledger?.charges.find(
                        (c) =>
                          c.id === (correctionTarget as PaymentDto).chargeId,
                      ),
                    }
                  : { charge: correctionTarget as ChargeDto })}
              />
            }
            onSaved={(refunded) => {
              setCorrection(null)
              setDone(
                refunded === null
                  ? t("voidDone")
                  : `${t("refundDone")} ${formatEgp(refunded, locale)}`,
              )
              focusAfterClose("[data-billing-title]")
            }}
          />
        </Dialog>
      )}

      {canWrite && ledger !== undefined && profileQuery.data !== undefined ? (
        <section className="grid gap-8 rounded-xl border border-line bg-surface p-4">
          <ChargeForm
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            mintKey={mint}
            visits={visits}
            ledger={feeLedger}
            onSaved={() => undefined}
          />
          <PaymentForm
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            mintKey={mint}
            profile={profileQuery.data}
            ledger={ledger}
            onSaved={() => undefined}
          />
        </section>
      ) : null}
    </div>
  )
}
