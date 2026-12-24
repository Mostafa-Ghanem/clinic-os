import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import { staffDirectoryEntrySchema } from "@clinic-os/shared/administration"
import { dateSchema } from "@clinic-os/shared/base"
import {
  AUDIT_ENTITIES,
  type AUDIT_ROLES,
  type AuditAction,
  type AuditEntity,
  type AuditEvent,
  type AuditEventList,
  type AuditSummary,
  auditEventListSchema,
  type MedicalAccess,
  type MedicalAccessList,
  type MedicalAccessSource,
  medicalAccessListSchema,
  type PAYMENT_METHODS,
} from "@clinic-os/shared/patient-records"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { DataTable, type DataTableColumn } from "@clinic-os/ui/data"
import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  formatEgp,
} from "../../lib/client.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const auditT = featureTranslator(arMessages, enMessages)
export type AuditKey = keyof typeof arMessages

const PAGE_SIZE = 20

export type StaffDirectoryEntry = {
  readonly userId: string
  readonly name: string
  readonly active: boolean
}

export type StaffDirectoryResponse = {
  readonly data: readonly StaffDirectoryEntry[]
}

function parseStaffDirectory(input: unknown): StaffDirectoryResponse {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    !Object.hasOwn(input, "data") ||
    Object.keys(input).length !== 1
  ) {
    throw new TypeError("Invalid staff directory response")
  }
  const rawData = (input as { readonly data: unknown }).data
  if (!Array.isArray(rawData)) {
    throw new TypeError("Invalid staff directory response")
  }
  return {
    data: rawData.map((entry) => staffDirectoryEntrySchema.parse(entry)),
  }
}

export type AuditMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type AuditHistoryProps = {
  readonly locale?: Locale | undefined
  readonly membership: AuditMembership
}

export type PatientAccessHistoryProps = {
  readonly locale?: Locale | undefined
  readonly membership: AuditMembership
  readonly patientId: string
}

export type AuditFilterChoice = {
  readonly entity: AuditEntity | ""
  readonly actorId: string
  readonly date: string
  readonly page: number
}

export const INITIAL_AUDIT_FILTER: AuditFilterChoice = {
  entity: "",
  actorId: "",
  date: "",
  page: 1,
}

const ENTITY_KEYS: Readonly<Record<AuditEntity, AuditKey>> = {
  clinic: "entity_clinic",
  branch: "entity_branch",
  room: "entity_room",
  provider: "entity_provider",
  membership: "entity_membership",
  staff_invitation: "entity_staff_invitation",
  staff_password_reset: "entity_staff_password_reset",
  service: "entity_service",
  schedule: "entity_schedule",
  schedule_exception: "entity_schedule_exception",
  patient: "entity_patient",
  allergy: "entity_allergy",
  condition: "entity_condition",
  consent: "entity_consent",
  attachment: "entity_attachment",
  appointment: "entity_appointment",
  visit: "entity_visit",
  prescription: "entity_prescription",
  charge: "entity_charge",
  payment: "entity_payment",
  payment_refund: "refund",
  charge_void: "void",
  cashbox_session: "entity_cashbox_session",
  expense: "entity_expense",
  medical_file_view: "entity_medical_file_view",
  previsit_form: "entity_previsit_form",
  waitlist_entry: "entity_waitlist_entry",
}

const ACTION_KEYS: Readonly<Record<AuditAction, AuditKey>> = {
  create: "action_create",
  update: "action_update",
  delete: "action_delete",
  status_change: "action_status_change",
}

const ACCESS_SOURCE_KEYS: Readonly<Record<MedicalAccessSource, AuditKey>> = {
  consent: "source_consent",
  health: "source_health",
  attachment_list: "source_attachment_list",
  attachment_download: "source_attachment_download",
  visits: "source_visits",
  prescription: "source_prescription",
  previsit_form: "source_previsit_form",
}

const AUDIT_ROLE_KEYS: Readonly<
  Record<(typeof AUDIT_ROLES)[number], AuditKey>
> = {
  owner: "role_owner",
  doctor: "role_doctor",
  secretary: "role_secretary",
  nurse: "role_nurse",
  accountant: "role_accountant",
  branch_manager: "role_branch_manager",
}

const PAYMENT_METHOD_KEYS: Readonly<
  Record<(typeof PAYMENT_METHODS)[number], AuditKey>
> = {
  cash: "method_cash",
  card: "method_card",
  transfer: "method_transfer",
  wallet: "method_wallet",
  instapay: "method_instapay",
}

export function canReadAudit(role: Role): boolean {
  return hasPermission(role, "audit:read")
}

export function entityLabel(locale: Locale, entity: AuditEntity): string {
  return auditT(locale, ENTITY_KEYS[entity])
}

export function actionLabel(locale: Locale, action: AuditAction): string {
  return auditT(locale, ACTION_KEYS[action])
}

export function accessSourceLabel(
  locale: Locale,
  source: MedicalAccessSource,
): string {
  return auditT(locale, ACCESS_SOURCE_KEYS[source])
}

export function staffNameFor(
  actorId: string | null,
  directory: ReadonlyMap<string, string>,
  locale: Locale,
): string {
  if (actorId === null) {
    return auditT(locale, "system")
  }
  return directory.get(actorId) ?? auditT(locale, "system")
}

function isAuditKey(key: string): key is AuditKey {
  return Object.hasOwn(arMessages, key)
}

// The server stores short codes. A code without a label gets a neutral word,
// so a raw English name never reaches the screen.
export function auditCodeLabel(
  locale: Locale,
  group: "field" | "status" | "kind",
  code: string,
): string {
  const key = `${group}_${code}`
  return auditT(locale, isAuditKey(key) ? key : `${group}_unknown`)
}

export function formatAuditSummary(
  summary: AuditSummary,
  locale: Locale,
): string {
  const parts: string[] = []
  if (summary.needsReview === true) {
    parts.push(auditT(locale, "needsReview"))
  }
  if (summary.amountPiastres !== undefined) {
    parts.push(
      `${auditT(locale, "summaryAmount")}: ${formatEgp(summary.amountPiastres, locale)}`,
    )
  }
  if (summary.discountPiastres !== undefined) {
    parts.push(
      `${auditT(locale, "summaryDiscount")}: ${formatEgp(summary.discountPiastres, locale)}`,
    )
  }
  if (summary.differencePiastres !== undefined) {
    parts.push(
      `${auditT(locale, "difference")}: ${formatEgp(summary.differencePiastres, locale)}`,
    )
  }
  if (summary.method !== undefined) {
    parts.push(
      `${auditT(locale, "summaryMethod")}: ${auditT(locale, PAYMENT_METHOD_KEYS[summary.method])}`,
    )
  }
  if (summary.role !== undefined) {
    parts.push(
      `${auditT(locale, "summaryRole")}: ${auditT(locale, AUDIT_ROLE_KEYS[summary.role])}`,
    )
  }
  if (summary.active !== undefined) {
    parts.push(
      auditT(locale, summary.active ? "summaryActive" : "summaryInactive"),
    )
  }
  if (summary.fromStatus !== undefined || summary.toStatus !== undefined) {
    const [from, to] = [summary.fromStatus, summary.toStatus].map((status) =>
      status === undefined ? "—" : auditCodeLabel(locale, "status", status),
    )
    parts.push(
      `${auditT(locale, "summaryStatus")}: ${from} ${locale === "ar" ? "←" : "→"} ${to}`,
    )
  }
  if (summary.fields !== undefined && summary.fields.length > 0) {
    const names = new Set(
      summary.fields.map((field) => auditCodeLabel(locale, "field", field)),
    )
    parts.push(
      `${auditT(locale, "summaryFields")}: ${[...names].join(locale === "ar" ? "، " : ", ")}`,
    )
  }
  if (summary.version !== undefined) {
    parts.push(
      `${auditT(locale, "summaryVersion")}: ${String(summary.version)}`,
    )
  }
  if (summary.itemCount !== undefined) {
    parts.push(
      `${auditT(locale, "summaryItems")}: ${String(summary.itemCount)}`,
    )
  }
  if (summary.kind !== undefined) {
    parts.push(
      `${auditT(locale, "summaryKind")}: ${auditCodeLabel(locale, "kind", summary.kind)}`,
    )
  }
  return parts.length > 0 ? parts.join(" · ") : "—"
}

export function withAuditFilter(
  current: AuditFilterChoice,
  change: Partial<Omit<AuditFilterChoice, "page">> | { readonly page: number },
): AuditFilterChoice {
  if ("page" in change && Object.keys(change).length === 1) {
    return { ...current, page: Math.max(1, change.page) }
  }
  return { ...current, ...change, page: 1 }
}

export function buildAuditQueryString(
  filter: AuditFilterChoice,
  pageSize = PAGE_SIZE,
): string {
  const params = new URLSearchParams({
    page: String(filter.page),
    pageSize: String(pageSize),
  })
  if (filter.entity !== "") {
    params.set("entity", filter.entity)
  }
  if (filter.actorId !== "") {
    params.set("actorId", filter.actorId)
  }
  if (filter.date !== "" && dateSchema.safeParse(filter.date).success) {
    params.set("date", filter.date)
  }
  return params.toString()
}

export function getStaffDirectory(
  clinicId: string,
  signal?: AbortSignal,
): Promise<StaffDirectoryResponse> {
  return apiRequest(
    `/v1/clinics/${clinicId}/staff-directory`,
    { parse: parseStaffDirectory },
    { signal },
  )
}

export function getAuditEvents(
  clinicId: string,
  filter: AuditFilterChoice,
  signal?: AbortSignal,
): Promise<AuditEventList> {
  return apiRequest(
    `/v1/clinics/${clinicId}/audit?${buildAuditQueryString(filter)}`,
    auditEventListSchema,
    { signal },
  )
}

export function getMedicalAccessHistory(
  clinicId: string,
  patientId: string,
  page: number,
  signal?: AbortSignal,
): Promise<MedicalAccessList> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${clinicId}/patients/${patientId}/medical-access?${params.toString()}`,
    medicalAccessListSchema,
    { signal },
  )
}

function errorMessageKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

function useStaffDirectoryMap(clinicId: string, enabled: boolean) {
  const query = useQuery({
    queryKey: ["audit", clinicId, "staff-directory"],
    queryFn: ({ signal }) => getStaffDirectory(clinicId, signal),
    enabled,
    retry: false,
  })
  const entries = query.data?.data ?? []
  const map = new Map<string, string>()
  for (const entry of entries) {
    map.set(entry.userId, entry.name)
  }
  return { entries, map }
}

// On a phone each entry reads as one block instead of a table wider than the
// screen. The column names stay for screen readers.
const ENTRIES =
  "rounded-xl border border-line bg-surface p-3 max-wide:[&_table]:block max-wide:[&_thead]:sr-only max-wide:[&_caption]:sr-only max-wide:[&_tbody]:block max-wide:[&_tr]:flex max-wide:[&_tr]:flex-wrap max-wide:[&_tr]:py-2 max-wide:[&_td]:py-0.5 [&_td]:break-words"

// The log is a page of its own. The access history sits inside the patient's
// page, which already has its main heading.
function AuditShell({
  locale,
  title,
  embedded = false,
  children,
}: {
  readonly locale: Locale
  readonly title: string
  readonly embedded?: boolean | undefined
  readonly children: ReactNode
}) {
  const Heading = embedded ? "h2" : "h1"
  return (
    <section
      dir={direction(locale)}
      className={embedded ? "space-y-4" : "mx-auto max-w-5xl space-y-4"}
    >
      <Heading
        className={`text-start font-semibold ${embedded ? "text-xl" : "text-2xl"}`}
      >
        {title}
      </Heading>
      {children}
    </section>
  )
}

function PaginationBar({
  locale,
  page,
  total,
  pageSize,
  onPageChange,
}: {
  readonly locale: Locale
  readonly page: number
  readonly total: number
  readonly pageSize: number
  readonly onPageChange: (nextPage: number) => void
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  if (total <= pageSize && page === 1) {
    return null
  }
  return (
    <div className="flex items-center justify-between gap-3">
      <Button
        variant="secondary"
        disabled={page <= 1}
        onClick={() => onPageChange(page - 1)}
      >
        {translate(locale, "services.previous")}
      </Button>
      <span className="text-sm text-muted">
        {auditT(locale, "pageOf")} {page} / {totalPages}
      </span>
      <Button
        variant="secondary"
        disabled={page >= totalPages}
        onClick={() => onPageChange(page + 1)}
      >
        {translate(locale, "services.next")}
      </Button>
    </div>
  )
}

function QueryStatus({
  locale,
  isPending,
  error,
  onRetry,
}: {
  readonly locale: Locale
  readonly isPending: boolean
  readonly error: unknown
  readonly onRetry: () => void
}) {
  if (isPending) {
    return (
      <p role="status" className="text-sm text-muted">
        {translate(locale, "services.loading")}
      </p>
    )
  }
  if (error !== null && error !== undefined) {
    return (
      <div role="alert" className="space-y-2">
        <p className="text-sm text-danger">
          {translate(locale, errorMessageKey(error))}
        </p>
        <Button variant="secondary" onClick={onRetry}>
          {auditT(locale, "retry")}
        </Button>
      </div>
    )
  }
  return null
}

export function AuditHistory({ locale = "ar", membership }: AuditHistoryProps) {
  const [scopeClinicId, setScopeClinicId] = useState(membership.clinicId)
  const [filter, setFilter] = useState<AuditFilterChoice>(INITIAL_AUDIT_FILTER)
  if (scopeClinicId !== membership.clinicId) {
    setScopeClinicId(membership.clinicId)
    setFilter(INITIAL_AUDIT_FILTER)
  }

  const allowed = canReadAudit(membership.role)
  const directory = useStaffDirectoryMap(membership.clinicId, allowed)
  const auditQuery = useQuery({
    queryKey: ["audit", membership.clinicId, "events", filter],
    queryFn: ({ signal }) =>
      getAuditEvents(membership.clinicId, filter, signal),
    enabled: allowed,
    retry: false,
  })

  const title = auditT(locale, "title")
  if (!allowed) {
    return (
      <AuditShell locale={locale} title={title}>
        <p role="alert" className="text-sm text-danger">
          {translate(locale, "errors.forbidden")}
        </p>
      </AuditShell>
    )
  }

  const columns: readonly DataTableColumn<AuditEvent>[] = [
    {
      key: "time",
      label: auditT(locale, "time"),
      cell: (row) => (
        <span dir="auto">{formatCairoDateTime(row.createdAt, locale)}</span>
      ),
    },
    {
      key: "staff",
      label: auditT(locale, "staff"),
      cell: (row) => staffNameFor(row.actorId, directory.map, locale),
    },
    {
      key: "entity",
      label: auditT(locale, "entity"),
      cell: (row) => entityLabel(locale, row.entity),
    },
    {
      key: "action",
      label: auditT(locale, "action"),
      cell: (row) =>
        row.entity === "appointment" && row.summary.toStatus === "done"
          ? auditT(locale, "action_visit_ended")
          : actionLabel(locale, row.action),
    },
    {
      key: "summary",
      label: auditT(locale, "summary"),
      cell: (row) => formatAuditSummary(row.summary, locale),
    },
  ]

  const entityOptions = [
    { value: "", label: auditT(locale, "allEntities") },
    ...AUDIT_ENTITIES.filter((entity) => entity !== "medical_file_view").map(
      (entity) => ({
        value: entity,
        label: entityLabel(locale, entity),
      }),
    ),
  ]
  const staffOptions = [
    { value: "", label: auditT(locale, "allStaff") },
    ...directory.entries.map((entry) => ({
      value: entry.userId,
      label: entry.name,
    })),
  ]

  return (
    <AuditShell locale={locale} title={title}>
      <div className="grid gap-3 sm:grid-cols-4">
        <Select
          label={auditT(locale, "entity")}
          value={filter.entity}
          options={entityOptions}
          onChange={(event) => {
            const value = event.currentTarget.value
            const nextEntity = AUDIT_ENTITIES.find((item) => item === value)
            setFilter((prev) =>
              withAuditFilter(prev, { entity: nextEntity ?? "" }),
            )
          }}
        />
        <Select
          label={auditT(locale, "staff")}
          value={filter.actorId}
          options={staffOptions}
          onChange={(event) => {
            const actorId = event.currentTarget.value
            setFilter((prev) => withAuditFilter(prev, { actorId }))
          }}
        />
        <Input
          type="date"
          label={auditT(locale, "date")}
          value={filter.date}
          onChange={(event) => {
            const date = event.currentTarget.value
            setFilter((prev) => withAuditFilter(prev, { date }))
          }}
        />
        <div className="flex items-end">
          <Button
            variant="secondary"
            onClick={() => setFilter(INITIAL_AUDIT_FILTER)}
          >
            {auditT(locale, "clearFilters")}
          </Button>
        </div>
      </div>

      <QueryStatus
        locale={locale}
        isPending={auditQuery.isPending}
        error={auditQuery.error}
        onRetry={() => {
          void auditQuery.refetch()
        }}
      />

      {auditQuery.data !== undefined ? (
        <>
          <div className={ENTRIES}>
            <DataTable
              columns={columns}
              rows={auditQuery.data.data}
              getRowKey={(row) => row.id}
              caption={title}
              emptyLabel={translate(locale, "ui.noRows")}
            />
          </div>
          <PaginationBar
            locale={locale}
            page={auditQuery.data.page}
            total={auditQuery.data.total}
            pageSize={auditQuery.data.pageSize}
            onPageChange={(page) =>
              setFilter((prev) => withAuditFilter(prev, { page }))
            }
          />
        </>
      ) : null}
    </AuditShell>
  )
}

export function PatientAccessHistory({
  locale = "ar",
  membership,
  patientId,
}: PatientAccessHistoryProps) {
  const scopeKey = `${membership.clinicId}:${patientId}`
  const [activeScope, setActiveScope] = useState(scopeKey)
  const [page, setPage] = useState(1)
  if (activeScope !== scopeKey) {
    setActiveScope(scopeKey)
    setPage(1)
  }

  const allowed = canReadAudit(membership.role)
  const directory = useStaffDirectoryMap(membership.clinicId, allowed)
  const accessQuery = useQuery({
    queryKey: ["audit", membership.clinicId, "medical-access", patientId, page],
    queryFn: ({ signal }) =>
      getMedicalAccessHistory(membership.clinicId, patientId, page, signal),
    enabled: allowed,
    retry: false,
  })

  const title = auditT(locale, "access")
  if (!allowed) {
    return (
      <AuditShell locale={locale} title={title} embedded>
        <p role="alert" className="text-sm text-danger">
          {translate(locale, "errors.forbidden")}
        </p>
      </AuditShell>
    )
  }

  const columns: readonly DataTableColumn<MedicalAccess>[] = [
    {
      key: "time",
      label: auditT(locale, "time"),
      cell: (row) => (
        <span dir="auto">{formatCairoDateTime(row.createdAt, locale)}</span>
      ),
    },
    {
      key: "staff",
      label: auditT(locale, "staff"),
      cell: (row) => staffNameFor(row.actorId, directory.map, locale),
    },
    {
      key: "source",
      label: auditT(locale, "source"),
      cell: (row) => accessSourceLabel(locale, row.source),
    },
  ]

  return (
    <AuditShell locale={locale} title={title} embedded>
      <QueryStatus
        locale={locale}
        isPending={accessQuery.isPending}
        error={accessQuery.error}
        onRetry={() => {
          void accessQuery.refetch()
        }}
      />

      {accessQuery.data !== undefined ? (
        <>
          <div className={ENTRIES}>
            <DataTable
              columns={columns}
              rows={accessQuery.data.data}
              getRowKey={(row) => row.id}
              caption={title}
              emptyLabel={translate(locale, "ui.noRows")}
            />
          </div>
          <PaginationBar
            locale={locale}
            page={accessQuery.data.page}
            total={accessQuery.data.total}
            pageSize={accessQuery.data.pageSize}
            onPageChange={setPage}
          />
        </>
      ) : null}
    </AuditShell>
  )
}
