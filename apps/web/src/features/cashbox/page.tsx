import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type ClinicProfile,
  clinicProfileSchema,
  staffDirectoryEntrySchema,
} from "@clinic-os/shared/administration"
import {
  type Cashbox,
  cashboxSchema,
  cashDifference,
  type DailyReport,
  dailyReportSchema,
  EXPENSE_CATEGORIES,
  type ExpenseDto,
  expenseDtoSchema,
} from "@clinic-os/shared/billing"
import { cairoDate } from "@clinic-os/shared/free-slots"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { type FormEvent, useRef, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatEgp,
  parseEgp,
  type ResponseSchema,
} from "../../lib/client.ts"
import { ReviewGuard } from "../../lib/review-guard.tsx"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import { focusAfterClose, focusHere } from "../scheduling/reception/focus.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const cashboxT = featureTranslator(arMessages, enMessages)
export type CashboxKey = keyof typeof arMessages

export type CashboxMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type CashboxPageProps = {
  readonly locale: Locale
  // Null means no signed-in staff session: nothing is requested.
  readonly membership: CashboxMembership | null
  readonly clinicId: string
  // UTC instant used as "now"; the default date is its Cairo calendar day.
  readonly now: string
  readonly mintKey?: (() => string) | undefined
}

type StaffEntry = {
  readonly userId: string
  readonly name: string
  readonly active: boolean
}
type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

// The drawer's controls appear only after the server answers and the list reloads.
function focusDrawer(control: "opening" | "counted" | "close") {
  focusAfterClose(`[data-drawer="${control}"]`)
}

export function canReadCashbox(role: Role): boolean {
  return hasPermission(role, "billing:read")
}

export function canActCashbox(role: Role): boolean {
  return hasPermission(role, "billing:write")
}

// Only the owner may close a drawer that belongs to someone else.
export function canCloseOtherDrawers(role: Role): boolean {
  return role === "owner"
}

export function isOwnDrawer(
  drawer: Pick<Cashbox, "id">,
  openBox: Pick<Cashbox, "id"> | null,
): boolean {
  return openBox !== null && openBox.id === drawer.id
}

export function closeOtherVisible(
  role: Role,
  drawer: Pick<Cashbox, "id" | "closedAt">,
  openBox: Pick<Cashbox, "id"> | null,
): boolean {
  return (
    canCloseOtherDrawers(role) &&
    drawer.closedAt === null &&
    !isOwnDrawer(drawer, openBox)
  )
}

// The branch the page opens on: the first active branch by id, unless the chosen one still exists.
export function activeCashboxBranch(
  profile: ClinicProfile,
  chosen: string | null,
): string | null {
  if (chosen !== null && profile.branches.some((b) => b.id === chosen))
    return chosen
  const first = profile.branches
    .map((b) => b.id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0]
  return first ?? null
}

export function staffNameOf(
  staff: readonly StaffEntry[],
  userId: string,
  unknownLabel: string,
): string {
  return staff.find((entry) => entry.userId === userId)?.name ?? unknownLabel
}

// Expense retries of the same payload reuse one key; any edit mints a fresh one.
export type IntentKey = { readonly key: string; readonly signature: string }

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

export function cashboxErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

// ---- wire clients (same-origin, through apiRequest) ----------------------

const clinicPath = (clinicId: string) =>
  `/v1/clinics/${encodeURIComponent(clinicId)}`

function dataEnvelope<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (
        typeof input !== "object" ||
        input === null ||
        Object.keys(input).length !== 1 ||
        !("data" in input)
      ) {
        throw new TypeError("Invalid cashbox envelope")
      }
      return schema.parse(input.data)
    },
  }
}

const staffListEnvelope: ResponseSchema<StaffEntry[]> = {
  parse(input: unknown): StaffEntry[] {
    if (
      typeof input !== "object" ||
      input === null ||
      Object.keys(input).length !== 1 ||
      !("data" in input)
    ) {
      throw new TypeError("Invalid staff envelope")
    }
    if (!Array.isArray(input.data)) throw new TypeError("Invalid staff list")
    return input.data.map((entry: unknown) =>
      staffDirectoryEntrySchema.parse(entry),
    )
  },
}

const openCashboxEnvelope: ResponseSchema<Cashbox | null> = {
  parse(input: unknown): Cashbox | null {
    if (
      typeof input !== "object" ||
      input === null ||
      Object.keys(input).length !== 1 ||
      !("data" in input)
    ) {
      throw new TypeError("Invalid cashbox envelope")
    }
    return input.data === null ? null : cashboxSchema.parse(input.data)
  },
}

export function getProfile(
  clinicId: string,
  signal?: AbortSignal,
): Promise<ClinicProfile> {
  return apiRequest(
    `${clinicPath(clinicId)}/profile`,
    dataEnvelope(clinicProfileSchema),
    { signal },
  )
}

export function getStaffDirectory(
  clinicId: string,
  signal?: AbortSignal,
): Promise<StaffEntry[]> {
  return apiRequest(
    `${clinicPath(clinicId)}/staff-directory`,
    staffListEnvelope,
    { signal },
  )
}

export function getOpenCashbox(
  clinicId: string,
  branchId: string,
  signal?: AbortSignal,
): Promise<Cashbox | null> {
  const query = new URLSearchParams({ branchId })
  return apiRequest(
    `${clinicPath(clinicId)}/cashboxes/open?${query.toString()}`,
    openCashboxEnvelope,
    { signal },
  )
}

export function getDailyReport(
  clinicId: string,
  branchId: string,
  date: string,
  signal?: AbortSignal,
): Promise<DailyReport> {
  const query = new URLSearchParams({ branchId, date })
  return apiRequest(
    `${clinicPath(clinicId)}/cashbox-report?${query.toString()}`,
    dataEnvelope(dailyReportSchema),
    {
      signal,
    },
  )
}

export function openCashbox(
  clinicId: string,
  branchId: string,
  openingPiastres: number,
): Promise<Cashbox> {
  return apiRequest(
    `${clinicPath(clinicId)}/cashboxes`,
    dataEnvelope(cashboxSchema),
    {
      method: "POST",
      body: { branchId, openingPiastres },
    },
  )
}

export function addExpense(
  clinicId: string,
  cashboxId: string,
  body: {
    readonly category: ExpenseCategory
    readonly amountPiastres: number
    readonly note: string | null
    readonly requestKey: string
  },
): Promise<ExpenseDto> {
  return apiRequest(
    `${clinicPath(clinicId)}/cashboxes/${encodeURIComponent(cashboxId)}/expenses`,
    dataEnvelope(expenseDtoSchema),
    {
      method: "POST",
      // The server refuses unknown keys, and callers pass wider objects.
      body: {
        category: body.category,
        amountPiastres: body.amountPiastres,
        note: body.note,
        requestKey: body.requestKey,
      },
    },
  )
}

export function closeCashbox(
  clinicId: string,
  cashboxId: string,
  countedPiastres: number,
): Promise<Cashbox> {
  return apiRequest(
    `${clinicPath(clinicId)}/cashboxes/${encodeURIComponent(cashboxId)}/close`,
    dataEnvelope(cashboxSchema),
    {
      method: "POST",
      body: { countedPiastres },
    },
  )
}

function invalidateCashbox(queryClient: QueryClient, clinicId: string) {
  void queryClient.invalidateQueries({ queryKey: ["cashbox", clinicId] })
}

// Signed amounts keep their sign; the number itself is always LTR.
function signed(piastres: number, locale: Locale): string {
  return formatEgp(piastres, locale)
}

// What closing will record, before it is confirmed.
export function CloseFacts({
  locale,
  countedPiastres,
  expectedPiastres,
}: {
  readonly locale: Locale
  readonly countedPiastres: number
  readonly expectedPiastres: number
}) {
  const difference = cashDifference(countedPiastres, expectedPiastres)
  return (
    <div role="status">
      <dl className="grid gap-2 sm:grid-cols-3">
        {(
          [
            ["expected", expectedPiastres],
            ["counted", countedPiastres],
            ["difference", difference],
          ] as const
        ).map(([key, piastres]) => (
          <div key={key}>
            <dt className="text-sm text-muted">{cashboxT(locale, key)}</dt>
            <dd
              className={
                key === "difference" && difference !== 0
                  ? "font-semibold text-danger"
                  : "font-semibold"
              }
            >
              <bdi dir="ltr">{signed(piastres, locale)}</bdi>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// ---- page ----------------------------------------------------------------

export function CashboxPage(props: CashboxPageProps) {
  return <CashboxScreen key={props.membership?.clinicId ?? "none"} {...props} />
}

function CashboxScreen({
  locale,
  membership,
  clinicId,
  now,
  mintKey,
}: CashboxPageProps) {
  const queryClient = useQueryClient()
  const role = membership?.role
  const access =
    membership !== null &&
    membership.clinicId === clinicId &&
    role !== undefined &&
    canReadCashbox(role)
  const canAct = access && role !== undefined && canActCashbox(role)
  const isOwner = access && role !== undefined && canCloseOtherDrawers(role)
  const mint = mintKey ?? defaultMintKey
  const t = (key: CashboxKey) => cashboxT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const [chosenBranch, setChosenBranch] = useState<string | null>(null)
  const [chosenDate, setChosenDate] = useState<string | null>(null)
  const [openingText, setOpeningText] = useState("")
  const [countedText, setCountedText] = useState("")
  const [closeReview, setCloseReview] = useState(false)
  const [closedNow, setClosedNow] = useState<Cashbox | null>(null)
  const [expenseCategory, setExpenseCategory] =
    useState<ExpenseCategory>("transport")
  const [expenseAmount, setExpenseAmount] = useState("")
  const [expenseNote, setExpenseNote] = useState("")
  const [closingOther, setClosingOther] = useState<string | null>(null)
  const [otherCounted, setOtherCounted] = useState("")
  const [otherConfirmed, setOtherConfirmed] = useState(false)
  const closing = useRef(false)
  const expenseIntent = useRef<IntentKey | null>(null)
  const expenseInFlight = useRef(false)

  const profileQuery = useQuery({
    queryKey: ["cashbox", clinicId, "profile"],
    queryFn: ({ signal }) => getProfile(clinicId, signal),
    enabled: access,
  })
  const branchId =
    profileQuery.data === undefined
      ? null
      : activeCashboxBranch(profileQuery.data, chosenBranch)
  const date = chosenDate ?? cairoDate(now)
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(date)

  const staffQuery = useQuery({
    queryKey: ["cashbox", clinicId, "staff"],
    queryFn: ({ signal }) => getStaffDirectory(clinicId, signal),
    enabled: access,
  })
  const openQuery = useQuery({
    queryKey: ["cashbox", clinicId, "open", branchId],
    queryFn: ({ signal }) => getOpenCashbox(clinicId, branchId ?? "", signal),
    enabled: access && branchId !== null,
  })
  const reportQuery = useQuery({
    queryKey: ["cashbox", clinicId, "report", branchId, date],
    queryFn: ({ signal }) =>
      getDailyReport(clinicId, branchId ?? "", date, signal),
    enabled: access && branchId !== null && dateValid,
  })

  const openBox = openQuery.data ?? null
  const staff = staffQuery.data ?? []

  const open = useMutation({
    mutationFn: (openingPiastres: number) =>
      openCashbox(clinicId, branchId ?? "", openingPiastres),
    onSuccess: () => {
      setOpeningText("")
      invalidateCashbox(queryClient, clinicId)
      focusDrawer("counted")
    },
    onError: () => invalidateCashbox(queryClient, clinicId),
  })

  const expense = useMutation({
    mutationFn: (variables: {
      readonly cashboxId: string
      readonly amountPiastres: number
      readonly note: string | null
      readonly requestKey: string
      readonly category: ExpenseCategory
    }) => addExpense(clinicId, variables.cashboxId, variables),
    onSuccess: () => {
      expenseIntent.current = null
      setExpenseAmount("")
      setExpenseNote("")
      invalidateCashbox(queryClient, clinicId)
    },
    onError: () => invalidateCashbox(queryClient, clinicId),
    onSettled: () => {
      expenseInFlight.current = false
    },
  })

  const close = useMutation({
    mutationFn: (variables: {
      readonly cashboxId: string
      readonly countedPiastres: number
    }) =>
      closeCashbox(clinicId, variables.cashboxId, variables.countedPiastres),
    onSuccess: (box) => {
      setClosedNow(box)
      setCloseReview(false)
      setCountedText("")
      invalidateCashbox(queryClient, clinicId)
      focusDrawer("opening")
    },
    onError: () => invalidateCashbox(queryClient, clinicId),
    onSettled: () => {
      closing.current = false
    },
  })

  const closeOther = useMutation({
    mutationFn: (variables: {
      readonly cashboxId: string
      readonly countedPiastres: number
    }) =>
      closeCashbox(clinicId, variables.cashboxId, variables.countedPiastres),
    onSuccess: () => {
      setClosingOther(null)
      setOtherCounted("")
      setOtherConfirmed(false)
      invalidateCashbox(queryClient, clinicId)
    },
    onError: () => invalidateCashbox(queryClient, clinicId),
    onSettled: () => {
      closing.current = false
    },
  })

  if (!access) {
    return (
      <div
        className="mx-auto max-w-3xl text-start"
        lang={locale}
        dir={direction(locale)}
      >
        <p role="status">{base("errors.forbidden")}</p>
      </div>
    )
  }

  const openingPiastres = parseEgp(openingText)
  const countedPiastres = parseEgp(countedText)
  const expensePiastres = parseEgp(expenseAmount)
  const otherCountedPiastres = parseEgp(otherCounted)

  function submitOpen(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (openingPiastres === null || branchId === null || open.isPending) return
    open.mutate(openingPiastres)
  }

  function submitExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (
      openBox === null ||
      expensePiastres === null ||
      expensePiastres <= 0 ||
      expenseInFlight.current
    )
      return
    const note = expenseNote.trim() === "" ? null : expenseNote.trim()
    const signature = JSON.stringify({
      cashboxId: openBox.id,
      category: expenseCategory,
      amountPiastres: expensePiastres,
      note,
    })
    expenseIntent.current = nextIntentKey(
      expenseIntent.current,
      signature,
      mint,
    )
    expenseInFlight.current = true
    expense.mutate({
      cashboxId: openBox.id,
      category: expenseCategory,
      amountPiastres: expensePiastres,
      note,
      requestKey: expenseIntent.current.key,
    })
  }

  const report = reportQuery.data

  return (
    <div
      className="mx-auto max-w-4xl space-y-4 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-[1.75rem] font-semibold">{t("title")}</h1>

      {profileQuery.isPending ? (
        <p role="status">{base("services.loading")}</p>
      ) : profileQuery.data === undefined || accessLost(profileQuery.error) ? (
        <div role="alert" className="space-y-2">
          <p>{base(cashboxErrorKey(profileQuery.error))}</p>
          <Button
            variant="secondary"
            onClick={() => void profileQuery.refetch()}
          >
            {t("retry")}
          </Button>
        </div>
      ) : profileQuery.data.branches.length === 0 ? (
        <p role="status">{t("noBranch")}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label={t("branch")}
            options={profileQuery.data.branches.map((b) => ({
              value: b.id,
              label: b.name,
            }))}
            value={branchId ?? ""}
            onChange={(event) => setChosenBranch(event.target.value)}
          />
          <Input
            type="date"
            dir="ltr"
            label={t("date")}
            value={date}
            onChange={(event) => setChosenDate(event.target.value)}
          />
        </div>
      )}

      {branchId === null ? null : (
        <>
          <section
            className="space-y-4 rounded-xl border border-line bg-surface p-4"
            aria-labelledby="own-drawer"
          >
            <h2 id="own-drawer" className="text-lg font-semibold">
              {t("title")}
            </h2>
            {openQuery.isError ? (
              <StaleNotice
                locale={locale}
                onRetry={() => void openQuery.refetch()}
              />
            ) : null}
            {openQuery.isPending ? (
              <p role="status">{base("services.loading")}</p>
            ) : openQuery.isError &&
              (openQuery.data === undefined || accessLost(openQuery.error)) ? (
              <div role="alert" className="space-y-2">
                <p>{base(cashboxErrorKey(openQuery.error))}</p>
                <Button
                  variant="secondary"
                  onClick={() => void openQuery.refetch()}
                >
                  {t("retry")}
                </Button>
              </div>
            ) : openBox === null ? (
              <form onSubmit={submitOpen} className="grid gap-4 sm:grid-cols-2">
                <Input
                  data-drawer="opening"
                  label={t("opening")}
                  inputMode="decimal"
                  value={openingText}
                  onChange={(event) => setOpeningText(event.target.value)}
                />
                <div className="sm:col-span-2">
                  <Button
                    type="submit"
                    disabled={
                      !canAct || openingPiastres === null || open.isPending
                    }
                  >
                    {t("open")}
                  </Button>
                </div>
                {openingText.trim() !== "" && openingPiastres === null ? (
                  <p role="alert" className="text-sm text-danger sm:col-span-2">
                    {t("invalidAmount")}
                  </p>
                ) : null}
                {open.isError ? (
                  <p role="alert" className="text-sm text-danger sm:col-span-2">
                    {base(cashboxErrorKey(open.error))}
                  </p>
                ) : null}
              </form>
            ) : (
              <dl className="grid gap-4 sm:grid-cols-4">
                <div>
                  <dt className="text-sm text-muted">{t("status")}</dt>
                  <dd>{t("statusOpen")}</dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t("opening")}</dt>
                  <dd>
                    <bdi dir="ltr">
                      {signed(openBox.openingPiastres, locale)}
                    </bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t("expected")}</dt>
                  <dd>
                    <bdi dir="ltr">
                      {signed(openBox.expectedPiastres, locale)}
                    </bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-sm text-muted">{t("counted")}</dt>
                  <dd>
                    <bdi dir="ltr">—</bdi>
                  </dd>
                </div>
              </dl>
            )}

            {openBox === null || !canAct ? null : (
              <form
                onSubmit={submitExpense}
                className="grid gap-4 sm:grid-cols-2"
              >
                <h3 className="text-base font-semibold sm:col-span-2">
                  {t("expense")}
                </h3>
                <Select
                  label={t("category")}
                  options={EXPENSE_CATEGORIES.map((c) => ({
                    value: c,
                    label: t(c),
                  }))}
                  value={expenseCategory}
                  onChange={(event) => {
                    setExpenseCategory(event.target.value as ExpenseCategory)
                    expenseIntent.current = null
                  }}
                />
                <Input
                  label={t("amount")}
                  inputMode="decimal"
                  value={expenseAmount}
                  onChange={(event) => {
                    setExpenseAmount(event.target.value)
                    expenseIntent.current = null
                  }}
                />
                <Input
                  label={t("note")}
                  value={expenseNote}
                  onChange={(event) => {
                    setExpenseNote(event.target.value)
                    expenseIntent.current = null
                  }}
                />
                {expenseAmount.trim() !== "" &&
                (expensePiastres === null || expensePiastres <= 0) ? (
                  <p role="alert" className="text-sm text-danger sm:col-span-2">
                    {t("invalidAmount")}
                  </p>
                ) : null}
                {expense.isError ? (
                  <p role="alert" className="text-sm text-danger sm:col-span-2">
                    {base(cashboxErrorKey(expense.error))}
                  </p>
                ) : null}
                <div className="sm:col-span-2">
                  <Button
                    type="submit"
                    disabled={
                      expensePiastres === null ||
                      expensePiastres <= 0 ||
                      expense.isPending
                    }
                  >
                    {t("expense")}
                  </Button>
                </div>
              </form>
            )}

            {openBox === null || !canAct ? null : closeReview ? (
              <div className="space-y-2 rounded-lg border border-line p-3">
                {countedPiastres === null ? null : (
                  <CloseFacts
                    locale={locale}
                    countedPiastres={countedPiastres}
                    expectedPiastres={openBox.expectedPiastres}
                  />
                )}
                <ReviewGuard className="flex gap-2">
                  <Button
                    disabled={countedPiastres === null || close.isPending}
                    onClick={() => {
                      // A second click can land before the button is disabled.
                      if (countedPiastres === null || closing.current) return
                      closing.current = true
                      close.mutate({ cashboxId: openBox.id, countedPiastres })
                    }}
                  >
                    {t("confirm")}
                  </Button>
                  <Button
                    ref={focusHere}
                    variant="secondary"
                    onClick={() => {
                      setCloseReview(false)
                      focusDrawer("close")
                    }}
                  >
                    {t("cancel")}
                  </Button>
                </ReviewGuard>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  data-drawer="counted"
                  label={t("counted")}
                  inputMode="decimal"
                  value={countedText}
                  onChange={(event) => setCountedText(event.target.value)}
                />
                <div className="sm:col-span-2">
                  <Button
                    data-drawer="close"
                    variant="secondary"
                    disabled={countedPiastres === null}
                    onClick={() => setCloseReview(true)}
                  >
                    {t("close")}
                  </Button>
                </div>
                {countedText.trim() !== "" && countedPiastres === null ? (
                  <p role="alert" className="text-sm text-danger sm:col-span-2">
                    {t("invalidAmount")}
                  </p>
                ) : null}
              </div>
            )}
            {close.isError ? (
              <p role="alert" className="text-sm text-danger">
                {base(cashboxErrorKey(close.error))}
              </p>
            ) : null}
            {closedNow === null ? null : (
              <div role="status" className="space-y-2">
                <dl className="grid gap-4 sm:grid-cols-4">
                  <div>
                    <dt className="text-sm text-muted">{t("expected")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(closedNow.expectedPiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("counted")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {closedNow.countedPiastres === null
                          ? "—"
                          : signed(closedNow.countedPiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("difference")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {closedNow.differencePiastres === null
                          ? "—"
                          : signed(closedNow.differencePiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                </dl>
              </div>
            )}
          </section>

          <section
            className="space-y-4 rounded-xl border border-line bg-surface p-4"
            aria-labelledby="daily-report"
          >
            <h2 id="daily-report" className="text-lg font-semibold">
              {t("report")}
            </h2>
            {reportQuery.isPending ? (
              <p role="status">{base("services.loading")}</p>
            ) : reportQuery.isError ? (
              <div role="alert" className="space-y-2">
                <p>{base(cashboxErrorKey(reportQuery.error))}</p>
                <Button
                  variant="secondary"
                  onClick={() => void reportQuery.refetch()}
                >
                  {t("retry")}
                </Button>
              </div>
            ) : report === undefined ? (
              <p role="status">{base("ui.noRows")}</p>
            ) : (
              <>
                <dl className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <dt className="text-sm text-muted">{t("cashPayments")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(report.cashPaymentPiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("cashRefunds")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(report.cashRefundPiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("expenses")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(report.expensePiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("net")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(report.netCashMovementPiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("opened")}</dt>
                    <dd>
                      <bdi dir="ltr">{report.openedCount}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("closed")}</dt>
                    <dd>
                      <bdi dir="ltr">{report.closedCount}</bdi>
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted">{t("difference")}</dt>
                    <dd>
                      <bdi dir="ltr">
                        {signed(report.closedDifferencePiastres, locale)}
                      </bdi>
                    </dd>
                  </div>
                </dl>
                <h3 className="font-semibold">{t("nonCash")}</h3>
                <ul className="space-y-2">
                  {report.nonCash.map((row) => (
                    <li
                      key={row.method}
                      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-line py-2"
                    >
                      <span className="font-semibold">{t(row.method)}</span>
                      <span>
                        {t("payments")}:{" "}
                        <bdi dir="ltr">
                          {signed(row.paymentPiastres, locale)}
                        </bdi>
                      </span>
                      <span>
                        {t("refunds")}:{" "}
                        <bdi dir="ltr">
                          {signed(row.refundPiastres, locale)}
                        </bdi>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {report === undefined ? null : (
            <section
              className="space-y-4 rounded-xl border border-line bg-surface p-4"
              aria-labelledby="drawers"
            >
              <h2 id="drawers" className="text-lg font-semibold">
                {t("drawers")}
              </h2>
              {report.drawers.length === 0 ? (
                <p role="status">{base("ui.noRows")}</p>
              ) : (
                <ul className="space-y-2">
                  {report.drawers.map((drawer) => (
                    <li
                      key={drawer.id}
                      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 border-b border-line py-2"
                    >
                      <p className="font-semibold">
                        {staffNameOf(staff, drawer.userId, t("unknownStaff"))}{" "}
                        <span className="font-normal text-muted">
                          {drawer.closedAt === null
                            ? t("statusOpen")
                            : t("statusClosed")}
                        </span>
                      </p>
                      <dl className="flex flex-wrap gap-x-6">
                        <div>
                          <dt className="text-sm text-muted">
                            {t("expected")}
                          </dt>
                          <dd>
                            <bdi dir="ltr">
                              {signed(drawer.expectedPiastres, locale)}
                            </bdi>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted">{t("counted")}</dt>
                          <dd>
                            <bdi dir="ltr">
                              {drawer.countedPiastres === null
                                ? "—"
                                : signed(drawer.countedPiastres, locale)}
                            </bdi>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-sm text-muted">
                            {t("difference")}
                          </dt>
                          <dd>
                            <bdi dir="ltr">
                              {drawer.differencePiastres === null
                                ? "—"
                                : signed(drawer.differencePiastres, locale)}
                            </bdi>
                          </dd>
                        </div>
                      </dl>
                      <div>
                        {closeOtherVisible(role ?? "owner", drawer, openBox) &&
                        closingOther !== drawer.id ? (
                          <Button
                            variant="secondary"
                            onClick={() => setClosingOther(drawer.id)}
                          >
                            {t("closeOther")}
                          </Button>
                        ) : null}
                        {closingOther === drawer.id && isOwner ? (
                          <form
                            className="space-y-2"
                            onSubmit={(event: FormEvent<HTMLFormElement>) => {
                              event.preventDefault()
                              if (
                                otherCountedPiastres === null ||
                                !otherConfirmed ||
                                closeOther.isPending
                              )
                                return
                              if (closing.current) return
                              closing.current = true
                              closeOther.mutate({
                                cashboxId: drawer.id,
                                countedPiastres: otherCountedPiastres,
                              })
                            }}
                          >
                            <Input
                              label={t("counted")}
                              inputMode="decimal"
                              value={otherCounted}
                              onChange={(event) =>
                                setOtherCounted(event.target.value)
                              }
                            />
                            <label className="flex min-h-11 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={otherConfirmed}
                                onChange={(event) =>
                                  setOtherConfirmed(event.target.checked)
                                }
                              />
                              <span>
                                {t("confirmOwner")}:{" "}
                                {staffNameOf(
                                  staff,
                                  drawer.userId,
                                  t("unknownStaff"),
                                )}
                              </span>
                            </label>
                            {otherCounted.trim() !== "" &&
                            otherCountedPiastres === null ? (
                              <p role="alert" className="text-sm text-danger">
                                {t("invalidAmount")}
                              </p>
                            ) : null}
                            {closeOther.isError ? (
                              <p role="alert" className="text-sm text-danger">
                                {base(cashboxErrorKey(closeOther.error))}
                              </p>
                            ) : null}
                            <Button
                              type="submit"
                              disabled={
                                otherCountedPiastres === null ||
                                !otherConfirmed ||
                                closeOther.isPending
                              }
                            >
                              {t("close")}
                            </Button>
                          </form>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
