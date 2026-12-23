import type { Id, Instant } from "@clinic-os/shared/base"
import {
  type Diagnosis,
  type Visit,
  type VisitCreate,
  type VisitPage,
  type VisitPatch,
  type VisitView,
  type Vitals,
  visitFullSchema,
  visitViewFor,
  visitVitalsSchema,
} from "@clinic-os/shared/visits"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { recordMedicalAccess } from "../medical-access/service.ts"
import * as repo from "./repo.ts"

const INT32_MAX = 2147483647
const NOTE_KEYS = ["complaint", "history", "exam", "plan", "nextVisitDate"]
const EMPTY_VITALS: Vitals = {
  bpSys: null,
  bpDia: null,
  pulse: null,
  tempC: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
}
const VITAL_KEYS = Object.keys(EMPTY_VITALS) as (keyof Vitals)[]

export interface VisitsServiceDeps {
  readonly clock: () => Date
  readonly newId: () => Id
}

interface Content extends repo.VisitNotes {
  readonly vitals: Vitals
  readonly diagnoses: Diagnosis[]
}

function compareText(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}

// Canonical order: primary first, then code and text ascending.
function sortDiagnoses(items: readonly Diagnosis[]): Diagnosis[] {
  return [...items].sort(
    (a, b) =>
      Number(b.isPrimary) - Number(a.isPrimary) ||
      compareText(a.icd10Code ?? "", b.icd10Code ?? "") ||
      compareText(a.text, b.text),
  )
}

function sameVitals(a: Vitals, b: Vitals): boolean {
  return VITAL_KEYS.every((key) => a[key] === b[key])
}

function sameDiagnoses(a: Diagnosis[], b: Diagnosis[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.icd10Code === b[index]?.icd10Code &&
        item.text === b[index]?.text &&
        item.isPrimary === b[index]?.isPrimary,
    )
  )
}

function toDto(header: repo.VisitHeader, content: Content | null): Visit {
  const common = {
    id: header.id,
    providerId: header.providerId,
    providerName: header.providerName,
    appointmentId: header.appointmentId,
    version: header.version,
    createdAt: header.createdAt,
    updatedAt: header.updatedAt,
    vitals: header.vitals,
  }
  if (content === null) {
    return visitVitalsSchema.parse({ ...common, view: "vitals" })
  }
  return visitFullSchema.parse({
    ...common,
    view: "full",
    complaint: content.complaint,
    history: content.history,
    exam: content.exam,
    plan: content.plan,
    nextVisitDate: content.nextVisitDate,
    diagnoses: content.diagnoses,
  })
}

function snapshotOf(content: Content): Record<string, unknown> {
  return {
    complaint: content.complaint,
    history: content.history,
    exam: content.exam,
    plan: content.plan,
    nextVisitDate: content.nextVisitDate,
    vitals: content.vitals,
    diagnoses: content.diagnoses,
  }
}

export function createVisitsService(deps: VisitsServiceDeps) {
  const now = (): Instant => deps.clock().toISOString()

  // Defense in depth: only owners and doctors may write, whatever the route guard let through.
  function assertWriter(scope: TenantContext): void {
    if (scope.role !== "owner" && scope.role !== "doctor") {
      throw new AppError("FORBIDDEN")
    }
  }

  function viewOf(scope: TenantContext): VisitView {
    const view = visitViewFor({ role: scope.role, active: true })
    if (view === null) {
      throw new AppError("FORBIDDEN")
    }
    return view
  }

  // Nurses never reach notes or diagnoses: the vitals view is built from the header alone.
  async function contentOf(
    scope: TenantContext,
    header: repo.VisitHeader,
  ): Promise<Content> {
    const notes = await repo.findNotes(scope, header.id)
    if (notes === undefined) {
      throw new AppError("NOT_FOUND")
    }
    return {
      ...notes,
      vitals: header.vitals,
      diagnoses: sortDiagnoses(
        await repo.findActiveDiagnoses(scope, header.id),
      ),
    }
  }

  async function readVisit(
    scope: TenantContext,
    patientId: Id,
    visitId: Id,
  ): Promise<Visit> {
    const header = await repo.findHeader(scope, patientId, visitId)
    if (header === undefined) {
      throw new AppError("NOT_FOUND")
    }
    return toDto(header, await contentOf(scope, header))
  }

  return {
    async list(
      scope: TenantContext,
      patientId: Id,
      page: number,
      pageSize: number,
    ): Promise<VisitPage> {
      await recordMedicalAccess(
        scope,
        patientId,
        "visits",
        deps.clock,
        deps.newId,
      )
      const view = viewOf(scope)
      const { total, rows } = await repo.listHeaders(
        scope,
        patientId,
        page,
        pageSize,
      )
      const data: Visit[] = []
      for (const header of rows) {
        data.push(
          toDto(
            header,
            view === "vitals" ? null : await contentOf(scope, header),
          ),
        )
      }
      return { data, page, pageSize, total }
    },

    async get(
      scope: TenantContext,
      patientId: Id,
      visitId: Id,
    ): Promise<Visit> {
      await recordMedicalAccess(
        scope,
        patientId,
        "visits",
        deps.clock,
        deps.newId,
      )
      const view = viewOf(scope)
      const header = await repo.findHeader(scope, patientId, visitId)
      if (header === undefined) {
        throw new AppError("NOT_FOUND")
      }
      return toDto(
        header,
        view === "vitals" ? null : await contentOf(scope, header),
      )
    },

    async create(
      scope: TenantContext,
      patientId: Id,
      input: VisitCreate,
    ): Promise<Visit> {
      assertWriter(scope)
      if (!(await repo.lockLivePatient(scope, patientId))) {
        throw new AppError("NOT_FOUND")
      }
      if (!(await repo.findActiveProvider(scope, input.providerId))) {
        throw new AppError("NOT_FOUND")
      }
      if (scope.role === "doctor") {
        const own = await repo.findProviderIdForUser(scope, scope.userId)
        if (own !== input.providerId) {
          throw new AppError("FORBIDDEN")
        }
      }
      if (input.appointmentId !== null) {
        const appointment = await repo.findAppointment(
          scope,
          input.appointmentId,
        )
        if (appointment === undefined || appointment.patientId !== patientId) {
          throw new AppError("NOT_FOUND")
        }
        if (appointment.providerId !== input.providerId) {
          throw new AppError("CONFLICT", [
            { path: "body.providerId", code: "mismatch" },
          ])
        }
        if (appointment.status !== "in_room" && appointment.status !== "done") {
          throw new AppError("CONFLICT", [
            { path: "body.appointmentId", code: "state" },
          ])
        }
        if (await repo.hasLiveVisitForAppointment(scope, input.appointmentId)) {
          throw new AppError("CONFLICT", [
            { path: "body.appointmentId", code: "already_linked" },
          ])
        }
      }
      const id = deps.newId()
      const at = now()
      await repo.insertVisit(scope, {
        id,
        patientId,
        providerId: input.providerId,
        appointmentId: input.appointmentId,
        at,
      })
      await repo.insertVitalsRow(scope, {
        id: deps.newId(),
        visitId: id,
        vitals: EMPTY_VITALS,
      })
      await repo.insertVisitAudit(scope, {
        id: deps.newId(),
        entityId: id,
        action: "create",
        fields: ["appointmentId", "providerId"],
        version: 1,
        at,
      })
      return readVisit(scope, patientId, id)
    },

    async patch(
      scope: TenantContext,
      patientId: Id,
      visitId: Id,
      patch: VisitPatch,
    ): Promise<Visit> {
      assertWriter(scope)
      if (!(await repo.lockLivePatient(scope, patientId))) {
        throw new AppError("NOT_FOUND")
      }
      const header = await repo.findHeader(scope, patientId, visitId)
      if (header === undefined) {
        throw new AppError("NOT_FOUND")
      }
      if (scope.role === "doctor") {
        const own = await repo.findProviderIdForUser(scope, scope.userId)
        if (own !== header.providerId) {
          throw new AppError("FORBIDDEN")
        }
      }
      // Stale versions conflict even when the submitted content matches the current content.
      if (header.version !== patch.expectedVersion) {
        throw new AppError("CONFLICT", [
          { path: "body.expectedVersion", code: "version_conflict" },
        ])
      }
      if (header.version >= INT32_MAX) {
        throw new AppError("CONFLICT", [
          { path: "body.expectedVersion", code: "version_overflow" },
        ])
      }
      const current = await contentOf(scope, header)
      const next: Content = {
        complaint:
          patch.complaint === undefined ? current.complaint : patch.complaint,
        history: patch.history === undefined ? current.history : patch.history,
        exam: patch.exam === undefined ? current.exam : patch.exam,
        plan: patch.plan === undefined ? current.plan : patch.plan,
        nextVisitDate:
          patch.nextVisitDate === undefined
            ? current.nextVisitDate
            : patch.nextVisitDate,
        vitals:
          patch.vitals === undefined
            ? current.vitals
            : (patch.vitals ?? EMPTY_VITALS),
        diagnoses:
          patch.diagnoses === undefined
            ? current.diagnoses
            : sortDiagnoses(patch.diagnoses),
      }
      if (patch.diagnoses !== undefined) {
        const codes = next.diagnoses
          .map((item) => item.icd10Code)
          .filter((code): code is string => code !== null)
        if ((await repo.findUnknownIcdCodes(scope, codes)).length > 0) {
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.diagnoses", code: "unknown_icd10" },
          ])
        }
      }
      const changed = [
        ...NOTE_KEYS.filter(
          (key) =>
            next[key as keyof repo.VisitNotes] !==
            current[key as keyof repo.VisitNotes],
        ),
        ...(sameVitals(next.vitals, current.vitals) ? [] : ["vitals"]),
        ...(sameDiagnoses(next.diagnoses, current.diagnoses)
          ? []
          : ["diagnoses"]),
      ].sort()
      if (changed.length === 0) {
        return toDto(header, current)
      }

      const at = now()
      const revisionId = deps.newId()
      const diagnosisIds = next.diagnoses.map(() => deps.newId())
      const applied = await repo.casUpdateNotes(scope, {
        patientId,
        visitId,
        expectedVersion: patch.expectedVersion,
        notes: {
          complaint: next.complaint,
          history: next.history,
          exam: next.exam,
          plan: next.plan,
          nextVisitDate: next.nextVisitDate,
        },
        at,
      })
      if (!applied) {
        throw new AppError("CONFLICT", [
          { path: "body.expectedVersion", code: "version_conflict" },
        ])
      }
      await repo.insertRevision(scope, {
        id: revisionId,
        visitId,
        version: header.version,
        snapshot: snapshotOf(current),
        at,
      })
      if (!sameVitals(next.vitals, current.vitals)) {
        await repo.updateVitalsRow(scope, visitId, next.vitals)
      }
      if (!sameDiagnoses(next.diagnoses, current.diagnoses)) {
        await repo.replaceDiagnoses(scope, {
          visitId,
          items: next.diagnoses,
          ids: diagnosisIds,
          at,
        })
      }
      await repo.insertVisitAudit(scope, {
        id: deps.newId(),
        entityId: visitId,
        action: "update",
        fields: changed,
        version: header.version + 1,
        at,
      })
      return readVisit(scope, patientId, visitId)
    },
  }
}
