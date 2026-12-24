import { useInfiniteQuery, useQueries } from "@tanstack/react-query"
import type { StaffMembership } from "../../clinic-session.tsx"
import { getLedger } from "../billing/api.ts"
import { listAttachments } from "../patients/attachments.tsx"
import { listConsents } from "../patients/consents.tsx"
import { getPrescription } from "../prescriptions/api.ts"
import { prescriptionKey } from "../prescriptions/editor.tsx"
import { listVisits } from "../visits/api.ts"
import { type HistoryKind, historyKinds, type SourcePage } from "./model.ts"

const VISIT_PAGE_SIZE = 10

type Visit = Awaited<ReturnType<typeof listVisits>>["data"][number]
type Rx = NonNullable<Awaited<ReturnType<typeof getPrescription>>>
type Attachment = Awaited<ReturnType<typeof listAttachments>>["data"][number]
type Consent = Awaited<ReturnType<typeof listConsents>>["data"][number]
type Payment = Awaited<ReturnType<typeof getLedger>>["payments"][number]

export type HistoryEntry = { readonly id: string; readonly at: string } & (
  | { readonly kind: "visits"; readonly visit: Visit }
  | {
      readonly kind: "prescriptions"
      readonly prescription: Rx
      readonly visitId: string
    }
  | { readonly kind: "files"; readonly file: Attachment }
  | { readonly kind: "consents"; readonly consent: Consent }
  | { readonly kind: "payments"; readonly payment: Payment }
)

type Page = SourcePage<HistoryEntry>

type Scope = {
  readonly clinicId: string
  readonly patientId: string
  readonly membership: StaffMembership | null
}

function useSource(
  scope: Scope,
  kind: HistoryKind,
  enabled: boolean,
  load: (page: number, signal: AbortSignal) => Promise<Page>,
) {
  return useInfiniteQuery({
    queryKey: ["history", scope.clinicId, scope.patientId, kind],
    queryFn: ({ pageParam, signal }) => load(pageParam, signal),
    initialPageParam: 1,
    getNextPageParam: (last, all) =>
      last.hasMore ? all.length + 1 : undefined,
    enabled,
  })
}

const more = (page: number, pageSize: number, total: number) =>
  page * pageSize < total

export function useHistorySources(scope: Scope) {
  const { clinicId, patientId, membership } = scope
  const kinds = historyKinds(membership, clinicId)
  const may = (kind: HistoryKind) => kinds.includes(kind)

  const visits = useSource(
    scope,
    "visits",
    may("visits"),
    async (n, signal) => {
      const query = { page: n, pageSize: VISIT_PAGE_SIZE }
      const list = await listVisits(clinicId, patientId, query, signal)
      return {
        entries: list.data.map((visit) => ({
          kind: "visits" as const,
          id: visit.id,
          at: visit.createdAt,
          visit,
        })),
        hasMore: more(n, VISIT_PAGE_SIZE, list.total),
      }
    },
  )
  const files = useSource(scope, "files", may("files"), async (n, signal) => {
    const list = await listAttachments(clinicId, patientId, n, signal)
    return {
      entries: list.data.map((file) => ({
        kind: "files" as const,
        id: file.id,
        at: file.createdAt,
        file,
      })),
      hasMore: more(n, list.pageSize, list.total),
    }
  })
  const consents = useSource(
    scope,
    "consents",
    may("consents"),
    async (n, signal) => {
      const list = await listConsents(clinicId, patientId, n, signal)
      return {
        entries: list.data.map((consent) => ({
          kind: "consents" as const,
          id: consent.id,
          at: consent.signedAt,
          consent,
        })),
        hasMore: more(n, list.pageSize, list.total),
      }
    },
  )
  const payments = useSource(
    scope,
    "payments",
    may("payments"),
    async (n, signal) => {
      const ledger = await getLedger(clinicId, patientId, n, signal)
      return {
        entries: ledger.payments.map((payment) => ({
          kind: "payments" as const,
          id: payment.id,
          at: payment.createdAt,
          payment,
        })),
        hasMore: ledger.payments.length >= ledger.pageSize,
      }
    },
  )

  // Prescriptions hang off visits, one request for each visit loaded.
  const loadedVisits = visits.data?.pages.flatMap((page) => page.entries) ?? []
  const prescriptions = useQueries({
    queries: may("prescriptions")
      ? loadedVisits.map((entry) => ({
          queryKey: prescriptionKey(clinicId, patientId, entry.id),
          queryFn: ({ signal }: { signal: AbortSignal }) =>
            getPrescription(clinicId, patientId, entry.id, signal),
        }))
      : [],
  })
  const prescriptionPage: Page = {
    entries: prescriptions.flatMap((query, index) => {
      const visit = loadedVisits[index]
      return query.data && visit !== undefined
        ? [
            {
              kind: "prescriptions" as const,
              id: visit.id,
              at: query.data.visitAt,
              prescription: query.data,
              visitId: visit.id,
            },
          ]
        : []
    }),
    // Its floor is the visits' floor.
    hasMore: false,
  }

  const lists = { visits, files, consents, payments }
  const listed = Object.entries(lists).filter(([kind]) =>
    may(kind as HistoryKind),
  ) as [keyof typeof lists, typeof visits][]
  const failed: HistoryKind[] = listed
    .filter(([, query]) => query.isError)
    .map(([kind]) => kind)
  if (
    may("prescriptions") &&
    (visits.isError || prescriptions.some((query) => query.isError))
  ) {
    failed.push("prescriptions")
  }

  return {
    kinds,
    pages: [
      ...listed.map(([, query]) => ({
        entries: query.data?.pages.flatMap((page) => page.entries) ?? [],
        hasMore: query.hasNextPage,
      })),
      prescriptionPage,
    ],
    failed,
    loading:
      listed.some(([, query]) => query.isPending) ||
      prescriptions.some((query) => query.isPending),
    loadingOlder: listed.some(([, query]) => query.isFetchingNextPage),
    loadOlder: () => {
      for (const [, query] of listed) {
        if (query.hasNextPage) void query.fetchNextPage()
      }
    },
    retry: () => {
      for (const [, query] of listed) {
        if (query.isError) void query.refetch()
      }
      for (const query of prescriptions) {
        if (query.isError) void query.refetch()
      }
    },
  }
}
