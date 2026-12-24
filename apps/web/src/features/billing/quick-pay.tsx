import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type { ClinicProfile } from "@clinic-os/shared/administration"
import type {
  Ledger,
  PaymentCreate,
  PaymentDto,
} from "@clinic-os/shared/billing"
import { Choice } from "@clinic-os/ui/choice"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useEffect, useReducer, useState } from "react"
import { formatEgp } from "../../lib/client.ts"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import {
  createPayment,
  getChargeServices,
  getLedger,
  getOpenCashbox,
  getProfile,
  searchBillingPatients,
} from "./api.ts"
import billingAr from "./ar.json" with { type: "json" }
import billingEn from "./en.json" with { type: "json" }
import {
  type BillingMembership,
  billingErrorKey,
  billingErrorText,
  canWriteBilling,
  chargeTitle,
  defaultMintKey,
  type IntentKey,
  nextIntentKey,
  PaymentLabel,
  type PrintWindow,
  parseAmount,
  Receipt,
} from "./page.tsx"
import quickPayAr from "./quick-pay/ar.json" with { type: "json" }
import quickPayEn from "./quick-pay/en.json" with { type: "json" }

const quickPayT = featureTranslator(quickPayAr, quickPayEn)
const billingT = featureTranslator(billingAr, billingEn)
export type QuickPayKey = keyof typeof quickPayAr

// Quick pay is for staff who can write billing. Other roles make no request.
export function quickPayAccess(
  membership: BillingMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    canWriteBilling(membership.role)
  )
}

// The payment the save created: the first one that was not in the list before it.
export function newPaymentId(
  before: readonly string[],
  payments: Ledger["payments"],
): string | null {
  return payments.find((payment) => !before.includes(payment.id))?.id ?? null
}

export type PaymentMethod = PaymentDto["method"]

export type QuickPayDraft = {
  readonly branchId: string
  readonly method: PaymentMethod
  readonly chargeId: string
  readonly amount: string
  readonly reference: string
}

const EMPTY_DRAFT: QuickPayDraft = {
  branchId: "",
  method: "cash",
  chargeId: "",
  amount: "",
  reference: "",
}

export type SubmitOutcome =
  | { readonly outcome: "saved" }
  | { readonly outcome: "failed"; readonly error: unknown }
  | { readonly outcome: "blocked" }

export type PaymentPost = (
  clinicId: string,
  patientId: string,
  body: PaymentCreate,
) => Promise<unknown>

export type QuickPayControllerOptions = {
  readonly clinicId: string
  readonly patientId: string
  readonly post: PaymentPost
  readonly mintKey: () => string
}

export type QuickPayController = {
  readonly clinicId: string
  patientId(): string
  draft(): QuickPayDraft
  edit(patch: Partial<QuickPayDraft>): void
  // A different patient clears the draft and the request key.
  selectPatient(patientId: string): void
  lastError(): unknown
  // openBoxId is the actor's own open drawer for the branch, or null when none.
  submit(openBoxId: string | null): Promise<SubmitOutcome>
}

// Plain state machine for the quick pay submit path. It has no React and no DOM,
// so every rule below is testable directly.
// - One submit in flight at a time: a second call while busy is blocked.
// - A retry of the same payload reuses the request key; any changed value mints a new one.
// - Cash needs an open drawer: without one nothing is sent.
// - A failed submit keeps the draft and the key so the retry is the same intent.
export function createQuickPayController(
  options: QuickPayControllerOptions,
): QuickPayController {
  let currentPatient = options.patientId
  let current: QuickPayDraft = EMPTY_DRAFT
  let intent: IntentKey | null = null
  let busy = false
  let failure: unknown = null

  return {
    clinicId: options.clinicId,
    patientId: () => currentPatient,
    draft: () => current,
    lastError: () => failure,
    edit(patch) {
      current = { ...current, ...patch }
    },
    selectPatient(patientId) {
      if (patientId === currentPatient) return
      currentPatient = patientId
      current = EMPTY_DRAFT
      intent = null
      failure = null
    },
    async submit(openBoxId) {
      if (busy) return { outcome: "blocked" }
      const snapshot = current
      const amountPiastres = parseAmount(snapshot.amount)
      if (amountPiastres === null || amountPiastres <= 0) {
        return { outcome: "blocked" }
      }
      if (snapshot.branchId === "") return { outcome: "blocked" }
      const isCash = snapshot.method === "cash"
      if (isCash && openBoxId === null) return { outcome: "blocked" }

      const patientId = currentPatient
      const body = {
        branchId: snapshot.branchId,
        chargeId: snapshot.chargeId === "" ? null : snapshot.chargeId,
        amountPiastres,
        method: snapshot.method,
        reference:
          snapshot.reference.trim() === "" ? null : snapshot.reference.trim(),
        cashboxId: isCash ? openBoxId : null,
      }
      const next = nextIntentKey(intent, JSON.stringify(body), options.mintKey)
      intent = next
      busy = true
      try {
        await options.post(options.clinicId, patientId, {
          ...body,
          requestKey: next.key,
        })
        failure = null
        if (patientId === currentPatient) {
          intent = null
          // Keep anything typed while the request was in flight.
          if (current === snapshot) {
            current = { ...current, amount: "", chargeId: "", reference: "" }
          }
        }
        return { outcome: "saved" }
      } catch (error) {
        failure = error
        return { outcome: "failed", error }
      } finally {
        busy = false
      }
    },
  }
}

export type QuickPayProps = {
  readonly locale: Locale
  // Null means no signed-in staff session: nothing is requested.
  readonly membership: BillingMembership | null
  readonly clinicId: string
  readonly printWindow?: PrintWindow | undefined
  // Injected so tests can supply fixed request keys.
  readonly mintKey?: (() => string) | undefined
}

type PickedPatient = { readonly id: string; readonly name: string }

export function QuickPay({
  locale,
  membership,
  clinicId,
  printWindow,
  mintKey,
}: QuickPayProps) {
  const access = quickPayAccess(membership, clinicId)
  const print = printWindow ?? { print: () => globalThis.print() }
  const mint = mintKey ?? defaultMintKey
  const t = (key: QuickPayKey) => quickPayT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const [draftText, setDraftText] = useState("")
  const [term, setTerm] = useState("")
  const [picked, setPicked] = useState<PickedPatient | null>(null)
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const [controller] = useState(() =>
    createQuickPayController({
      clinicId,
      patientId: "",
      post: createPayment,
      mintKey: mint,
    }),
  )

  const searchQuery = useQuery({
    queryKey: ["billing", clinicId, "patients", term],
    queryFn: ({ signal }) => searchBillingPatients(clinicId, term, signal),
    enabled: access && term !== "",
  })

  if (!access) {
    return <p role="status">{base("errors.forbidden")}</p>
  }

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTerm(draftText.trim())
  }

  function pick(patient: PickedPatient) {
    controller.selectPatient(patient.id)
    setPicked(patient)
    rerender()
  }

  return (
    <div
      className="mx-auto max-w-2xl space-y-4 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-[1.75rem] font-semibold">{t("title")}</h1>
      {picked === null ? (
        <section className="space-y-4 rounded-xl border border-line bg-surface p-4">
          <h2 className="text-lg font-semibold">{t("choosePatient")}</h2>
          <form onSubmit={search} className="flex flex-wrap items-end gap-2">
            <Input
              label={t("search")}
              value={draftText}
              onChange={(event) => setDraftText(event.target.value)}
            />
            <Button type="submit">{t("searchButton")}</Button>
          </form>
          {term === "" ? null : searchQuery.isPending ? (
            <p role="status">{base("services.loading")}</p>
          ) : searchQuery.isError ? (
            <p role="alert">{base(billingErrorKey(searchQuery.error))}</p>
          ) : searchQuery.data.data.length === 0 ? (
            <p role="status">{t("noPatients")}</p>
          ) : (
            <ul className="space-y-2">
              {searchQuery.data.data.map((patient) => (
                <li key={patient.id}>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      pick({ id: patient.id, name: patient.fullName })
                    }
                  >
                    {patient.fullName}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{picked.name}</h2>
            <Button
              variant="secondary"
              onClick={() => {
                setPicked(null)
                setTerm("")
              }}
            >
              {t("changePatient")}
            </Button>
          </div>
          {/* Keyed by patient so the ledger, the saved state and the form restart. */}
          <QuickPayPatient
            key={picked.id}
            locale={locale}
            clinicId={clinicId}
            patientId={picked.id}
            controller={controller}
            onChange={rerender}
            printWindow={print}
          />
        </div>
      )}
    </div>
  )
}

type PatientProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly patientId: string
  readonly controller: QuickPayController
  readonly onChange: () => void
  readonly printWindow: PrintWindow
}

export function QuickPayPatient({
  locale,
  clinicId,
  patientId,
  controller,
  onChange,
  printWindow,
}: PatientProps) {
  const queryClient = useQueryClient()
  const t = (key: QuickPayKey) => quickPayT(locale, key)
  const b = (key: keyof typeof billingAr) => billingT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)
  const draft = controller.draft()
  // Payment ids that existed before the last successful save.
  const [before, setBefore] = useState<readonly string[] | null>(null)
  const [receiptFor, setReceiptFor] = useState<string | null>(null)

  // Page 1 is the same cache entry the full billing page uses.
  const ledgerQuery = useQuery({
    queryKey: ["billing", clinicId, "ledger", patientId, 1],
    queryFn: ({ signal }) => getLedger(clinicId, patientId, 1, signal),
  })
  const profileQuery = useQuery({
    queryKey: ["billing", clinicId, "profile"],
    queryFn: ({ signal }) => getProfile(clinicId, signal),
  })
  const servicesQuery = useQuery({
    queryKey: ["billing", clinicId, "services"],
    queryFn: ({ signal }) => getChargeServices(clinicId, signal),
  })
  // Cash needs the actor's own open drawer for the chosen branch.
  const boxQuery = useQuery({
    queryKey: ["billing", clinicId, "cashbox", draft.branchId],
    queryFn: ({ signal }) => getOpenCashbox(clinicId, draft.branchId, signal),
    enabled: draft.method === "cash" && draft.branchId !== "",
  })

  const profile: ClinicProfile | undefined = profileQuery.data
  const soleBranch =
    profile !== undefined && profile.branches.length === 1
      ? profile.branches[0]
      : undefined
  useEffect(() => {
    if (draft.branchId === "" && soleBranch !== undefined) {
      controller.edit({ branchId: soleBranch.id })
      onChange()
    }
  }, [controller, draft.branchId, soleBranch, onChange])

  if (ledgerQuery.isPending || profileQuery.isPending) {
    return <p role="status">{base("services.loading")}</p>
  }
  if (
    ledgerQuery.data === undefined ||
    profileQuery.data === undefined ||
    accessLost(ledgerQuery.error) ||
    accessLost(profileQuery.error)
  ) {
    return (
      <p role="alert">
        {base(billingErrorKey(ledgerQuery.error ?? profileQuery.error))}
      </p>
    )
  }

  const ledger = ledgerQuery.data
  const created = before === null ? null : newPaymentId(before, ledger.payments)
  const openBoxId = boxQuery.data?.id ?? null
  const isCash = draft.method === "cash"
  const amountPiastres = parseAmount(draft.amount)
  const amountInvalid = draft.amount.trim() !== "" && amountPiastres === null
  const canSubmit =
    amountPiastres !== null &&
    amountPiastres > 0 &&
    draft.branchId !== "" &&
    (!isCash || openBoxId !== null)
  // Charges that still owe money, with the server amount (it covers every payment, not this page).
  const openCharges = ledger.charges.filter(
    (charge) => charge.outstandingPiastres > 0,
  )

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const outcome = await controller.submit(openBoxId)
    if (outcome.outcome === "blocked") return
    void queryClient.invalidateQueries({ queryKey: ["billing", clinicId] })
    void queryClient.invalidateQueries({ queryKey: ["cashbox", clinicId] })
    if (outcome.outcome === "saved") {
      setBefore(ledger.payments.map((payment) => payment.id))
    }
    onChange()
  }

  const failure = controller.lastError()

  return (
    <section className="space-y-6">
      {ledgerQuery.isError || profileQuery.isError ? (
        <StaleNotice
          locale={locale}
          onRetry={() => {
            void ledgerQuery.refetch()
            void profileQuery.refetch()
          }}
        />
      ) : null}
      <p className="text-lg font-semibold">
        {t("balance")}:{" "}
        <span dir="ltr">{formatEgp(ledger.balancePiastres, locale)}</span>
      </p>

      {before === null ? null : created === null ? (
        <p role="status">{t("updating")}</p>
      ) : (
        <div className="space-y-2" role="status">
          <p>{t("saved")}</p>
          <p>
            {t("newBalance")}:{" "}
            <span dir="ltr">{formatEgp(ledger.balancePiastres, locale)}</span>
          </p>
          <Button variant="secondary" onClick={() => setReceiptFor(created)}>
            {t("showReceipt")}
          </Button>
        </div>
      )}

      {receiptFor === null || receiptFor !== created ? null : (
        <Receipt
          locale={locale}
          clinicId={clinicId}
          patientId={patientId}
          paymentId={receiptFor}
          printWindow={printWindow}
        />
      )}

      <form
        onSubmit={submit}
        className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2"
        lang={locale}
        dir={direction(locale)}
      >
        <h3 className="text-lg font-semibold sm:col-span-2">{b("payment")}</h3>
        <p className="text-sm text-muted sm:col-span-2">{t("onAccount")}</p>
        <Select
          label={b("branch")}
          chooseLabel={base("ui.choose")}
          options={(profile?.branches ?? []).map((branch) => ({
            value: branch.id,
            label: branch.name,
          }))}
          value={draft.branchId}
          onChange={(event) => {
            controller.edit({ branchId: event.target.value })
            onChange()
          }}
        />
        <div className="sm:col-span-2">
          <Choice
            legend={b("method")}
            options={(
              ["cash", "card", "transfer", "wallet", "instapay"] as const
            ).map((method) => ({ value: method, label: b(method) }))}
            value={draft.method}
            onChange={(method) => {
              controller.edit({ method: method as PaymentMethod })
              onChange()
            }}
          />
        </div>
        <Select
          label={t("unpaid")}
          chooseLabel={t("onAccount")}
          options={openCharges.map((charge) => ({
            value: charge.id,
            label: `${chargeTitle(charge, servicesQuery.data?.data ?? [], locale)} — ${t("outstanding")}: ${formatEgp(charge.outstandingPiastres, locale)}`,
          }))}
          value={draft.chargeId}
          onChange={(event) => {
            controller.edit({ chargeId: event.target.value })
            onChange()
          }}
        />
        <Input
          label={b("amount")}
          inputMode="decimal"
          value={draft.amount}
          onChange={(event) => {
            controller.edit({ amount: event.target.value })
            onChange()
          }}
        />
        {isCash ? null : (
          <Input
            label={b("reference")}
            value={draft.reference}
            onChange={(event) => {
              controller.edit({ reference: event.target.value })
              onChange()
            }}
          />
        )}
        {isCash && draft.branchId !== "" && boxQuery.data === null ? (
          <p role="status" className="sm:col-span-2">
            <a
              className="inline-flex min-h-11 items-center underline"
              href={`/reception/clinics/${clinicId}/cashbox`}
            >
              {b("openCashbox")}
            </a>
          </p>
        ) : null}
        {amountInvalid ? (
          <p role="alert" className="text-sm text-danger sm:col-span-2">
            {b("invalidAmount")}
          </p>
        ) : null}
        {failure === null ? null : (
          <p role="alert" className="text-sm text-danger sm:col-span-2">
            {billingErrorText(failure, locale)}
          </p>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" disabled={!canSubmit}>
            <PaymentLabel locale={locale} piastres={amountPiastres} />
          </Button>
        </div>
      </form>
    </section>
  )
}
