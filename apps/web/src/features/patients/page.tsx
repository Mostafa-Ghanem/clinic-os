import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import type {
  Patient,
  PatientList as PatientListResponse,
} from "@clinic-os/shared/patients"
import { hasPermission } from "@clinic-os/shared/permissions"
import { Button, Input } from "@clinic-os/ui/controls"
import { DataTable } from "@clinic-os/ui/data"
import { Dialog } from "@clinic-os/ui/overlays"
import { Loading } from "@clinic-os/ui/states"
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { FormEvent, ReactNode } from "react"
import { useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import { ApiError, formatCalendarDate } from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import {
  createPatient,
  listPatients,
  PATIENTS_PAGE_SIZE,
  type PatientListQuery,
} from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import { FailureNotice, PatientForm, type PatientSave } from "./form.tsx"

const patientT = featureTranslator(arMessages, enMessages)
type PatientKey = keyof typeof arMessages

export type PatientListChoice = {
  readonly page: number
  // Null means no search term, so the query omits q.
  readonly q: string | null
}

export const INITIAL_PATIENT_CHOICE: PatientListChoice = { page: 1, q: null }

export type PatientListProps = {
  readonly locale: Locale
  readonly clinicId: string
  // The selected route membership, or null when the user is not a member.
  readonly membership: StaffMembership | null
  // T1-05 supplies the detail link; until then names render as text.
  readonly renderPatientName?: (patient: Patient) => ReactNode
}

// The API takes q only when there is a search term, so null maps to undefined.
export function listQueryOf(choice: PatientListChoice): PatientListQuery {
  return { page: choice.page, q: choice.q ?? undefined }
}

export function patientListKey(clinicId: string, choice: PatientListChoice) {
  return ["patients", clinicId, "list", choice.page, choice.q] as const
}

export function changeSearch(
  _choice: PatientListChoice,
  q: string | null,
): PatientListChoice {
  return { page: 1, q }
}

export function changePage(
  choice: PatientListChoice,
  page: number,
): PatientListChoice {
  return { ...choice, page }
}

export function hasNextPage(page: number, total: number): boolean {
  return page * PATIENTS_PAGE_SIZE < total
}

// Only this clinic's list queries are invalidated after a create.
export function invalidatePatientLists(
  client: QueryClient,
  clinicId: string,
): Promise<void> {
  return client.invalidateQueries({ queryKey: ["patients", clinicId, "list"] })
}

export function canReadPatients(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    membership !== null &&
    membership.clinicId === clinicId &&
    hasPermission(membership.role, "patients:read")
  )
}

export function canCreatePatients(
  membership: StaffMembership | null,
  clinicId: string,
): boolean {
  return (
    canReadPatients(membership, clinicId) &&
    membership !== null &&
    hasPermission(membership.role, "patients:write")
  )
}

function errorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export function PatientList({
  locale,
  clinicId,
  membership,
  renderPatientName,
}: PatientListProps) {
  const queryClient = useQueryClient()
  const canRead = canReadPatients(membership, clinicId)
  const canCreate = canCreatePatients(membership, clinicId)
  const [choice, setChoice] = useState(INITIAL_PATIENT_CHOICE)
  const [draft, setDraft] = useState("")
  const [dialogOpen, setDialogOpen] = useState(false)
  const [trackedClinic, setTrackedClinic] = useState(clinicId)
  if (trackedClinic !== clinicId) {
    setTrackedClinic(clinicId)
    setChoice(INITIAL_PATIENT_CHOICE)
    setDraft("")
    setDialogOpen(false)
  }

  const t = (key: PatientKey) => patientT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const listQuery = useQuery({
    queryKey: patientListKey(clinicId, choice),
    queryFn: ({ signal }) =>
      listPatients(clinicId, listQueryOf(choice), signal),
    enabled: canRead,
  })

  const create = useMutation({
    mutationFn: (save: PatientSave) => {
      if (save.mode !== "create") {
        return Promise.reject(new Error("Only create is supported here"))
      }
      return createPatient(clinicId, save.input)
    },
    onSuccess: () => {
      setDialogOpen(false)
      return invalidatePatientLists(queryClient, clinicId)
    },
  })

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setChoice(changeSearch(choice, draft.trim() === "" ? null : draft))
  }

  if (!canRead) {
    return (
      <div dir={direction(locale)} lang={locale} className="p-6 text-start">
        <p role="alert">{base("errors.forbidden")}</p>
      </div>
    )
  }

  const data: PatientListResponse | undefined = listQuery.data
  const rows = data?.data ?? []
  const total = data?.total ?? 0

  return (
    <div className="space-y-5 text-start" lang={locale} dir={direction(locale)}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-semibold wide:text-[1.75rem]">
          {t("title")}
        </h1>
        {canCreate ? (
          <Dialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            title={t("add")}
            description={t("title")}
            closeLabel={base("ui.close")}
            trigger={<Button>{t("add")}</Button>}
          >
            <PatientForm
              locale={locale}
              clinicId={clinicId}
              current={null}
              pending={create.isPending}
              onSave={(save) => create.mutateAsync(save)}
              onCancel={() => setDialogOpen(false)}
            />
          </Dialog>
        ) : null}
      </div>

      <form
        className="flex flex-wrap items-end gap-3 wide:max-w-xl"
        onSubmit={submitSearch}
      >
        <div className="min-w-56 flex-1">
          <Input
            type="search"
            name="q"
            label={t("search")}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <Button type="submit" variant="secondary">
          {t("search")}
        </Button>
      </form>

      {listQuery.isPending ? (
        <Loading label={base("services.loading")} />
      ) : listQuery.isError ? (
        <FailureNotice
          locale={locale}
          messageKey={errorKey(listQuery.error)}
          onRetry={() => void listQuery.refetch()}
        />
      ) : (
        <DataTable
          caption={t("title")}
          emptyLabel={base("ui.noRows")}
          rows={rows}
          getRowKey={(patient) => patient.id}
          columns={[
            {
              key: "fullName",
              label: t("fullName"),
              cell: (patient) =>
                renderPatientName === undefined
                  ? patient.fullName
                  : renderPatientName(patient),
            },
            {
              key: "phone",
              label: t("phoneE164"),
              cell: (patient) =>
                patient.phoneE164 === null ? null : (
                  <span className="whitespace-nowrap">
                    <Code>{patient.phoneE164}</Code>
                  </span>
                ),
            },
            {
              key: "birthDate",
              label: t("birthDate"),
              cell: (patient) =>
                patient.birthDate === null ? null : (
                  <span dir="auto">
                    {formatCalendarDate(patient.birthDate, locale)}
                  </span>
                ),
            },
          ]}
        />
      )}

      <nav className="flex items-center justify-between gap-2">
        <Button
          variant="secondary"
          disabled={choice.page <= 1}
          onClick={() => setChoice(changePage(choice, choice.page - 1))}
        >
          {base("services.previous")}
        </Button>
        <Button
          variant="secondary"
          disabled={!hasNextPage(choice.page, total)}
          onClick={() => setChoice(changePage(choice, choice.page + 1))}
        >
          {base("services.next")}
        </Button>
      </nav>
    </div>
  )
}
