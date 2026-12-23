import type { Database } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import { bookingPhoneMatches } from "@clinic-os/db/schema/booking-phone-matches"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments } from "@clinic-os/db/schema/scheduling"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { hasPermission } from "@clinic-os/shared/permissions"
import { and, desc, eq, isNull, ne } from "drizzle-orm"
import type { Hono } from "hono"
import { v7 as uuidv7 } from "uuid"
import { z } from "zod"
import { requirePermission } from "../../lib/guard.ts"
import { AppError, type HttpEnv, jsonBody, parseInput } from "../../lib/http.ts"
import type { AuthConfig } from "../auth/instance.ts"

export interface PhoneMatchRoutesDeps {
  readonly database: Database
  readonly config: AuthConfig
  readonly clock?: () => Date
  readonly newId?: () => Id
}

const resolveSchema = z.strictObject({
  action: z.enum(["link", "dismiss"]),
})

export function registerPhoneMatchRoutes(
  app: Hono<HttpEnv>,
  deps: PhoneMatchRoutesDeps,
): void {
  const clock = deps.clock ?? (() => new Date())
  const newId = deps.newId ?? uuidv7
  const base = "/v1/clinics/:clinicId/booking-phone-matches"

  app.get(
    base,
    requirePermission("patients:read", deps, async (context, scope) => {
      if (!hasPermission(scope.role, "appointments:read")) {
        throw new AppError("FORBIDDEN")
      }
      const rows = await scope.orm
        .select({
          id: bookingPhoneMatches.id,
          appointmentId: bookingPhoneMatches.appointmentId,
          newPatientId: bookingPhoneMatches.newPatientId,
          matchedPatientId: bookingPhoneMatches.matchedPatientId,
          status: bookingPhoneMatches.status,
          createdAt: bookingPhoneMatches.createdAt,
          bookingCode: appointments.bookingCode,
          startsAt: appointments.startsAt,
        })
        .from(bookingPhoneMatches)
        .innerJoin(
          appointments,
          and(
            eq(appointments.clinicId, bookingPhoneMatches.clinicId),
            eq(appointments.id, bookingPhoneMatches.appointmentId),
          ),
        )
        .where(
          and(
            eq(bookingPhoneMatches.clinicId, scope.clinicId),
            eq(bookingPhoneMatches.status, "pending"),
          ),
        )
        .orderBy(desc(bookingPhoneMatches.createdAt))
        .limit(100)

      const data = await Promise.all(
        rows.map(async (row) => {
          const [newPatient] = await scope.orm
            .select({ fullName: patients.fullName })
            .from(patients)
            .where(
              and(
                eq(patients.clinicId, scope.clinicId),
                eq(patients.id, row.newPatientId),
              ),
            )
            .limit(1)
          const [matchedPatient] = await scope.orm
            .select({ fullName: patients.fullName })
            .from(patients)
            .where(
              and(
                eq(patients.clinicId, scope.clinicId),
                eq(patients.id, row.matchedPatientId),
              ),
            )
            .limit(1)
          return {
            id: row.id,
            appointmentId: row.appointmentId,
            bookingCode: row.bookingCode,
            startsAt: row.startsAt,
            newPatientId: row.newPatientId,
            newPatientName: newPatient?.fullName ?? null,
            matchedPatientId: row.matchedPatientId,
            matchedPatientName: matchedPatient?.fullName ?? null,
            status: row.status,
            createdAt: row.createdAt,
          }
        }),
      )
      return context.json({ data })
    }),
  )

  app.post(
    `${base}/:matchId/resolve`,
    requirePermission("patients:write", deps, async (context, scope) => {
      if (!hasPermission(scope.role, "appointments:write")) {
        throw new AppError("FORBIDDEN")
      }
      const matchId = parseInput(
        idSchema,
        context.req.param("matchId"),
        "path.matchId",
      )
      const body = await jsonBody(context.req, resolveSchema, "body")
      const now = clock().toISOString()

      const [match] = await scope.orm
        .select()
        .from(bookingPhoneMatches)
        .where(
          and(
            eq(bookingPhoneMatches.clinicId, scope.clinicId),
            eq(bookingPhoneMatches.id, matchId),
          ),
        )
        .limit(1)
        .for("update")

      if (!match) throw new AppError("NOT_FOUND")
      if (match.status !== "pending") throw new AppError("CONFLICT")

      if (body.action === "link") {
        const [targetPatient] = await scope.orm
          .select({ id: patients.id })
          .from(patients)
          .where(
            and(
              eq(patients.clinicId, scope.clinicId),
              eq(patients.id, match.matchedPatientId),
              isNull(patients.deletedAt),
            ),
          )
          .limit(1)
        if (!targetPatient) throw new AppError("NOT_FOUND")

        const updatedAppt = await scope.orm
          .update(appointments)
          .set({ patientId: match.matchedPatientId, updatedAt: now })
          .where(
            and(
              eq(appointments.clinicId, scope.clinicId),
              eq(appointments.id, match.appointmentId),
              eq(appointments.patientId, match.newPatientId),
              isNull(appointments.deletedAt),
            ),
          )
          .returning({ id: appointments.id })
        if (updatedAppt.length !== 1) throw new AppError("CONFLICT")

        await scope.orm
          .update(bookingPhoneMatches)
          .set({
            status: "linked",
            resolvedBy: scope.userId,
            resolvedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(bookingPhoneMatches.clinicId, scope.clinicId),
              eq(bookingPhoneMatches.id, match.id),
            ),
          )
        await scope.orm
          .update(bookingPhoneMatches)
          .set({
            status: "dismissed",
            resolvedBy: scope.userId,
            resolvedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(bookingPhoneMatches.clinicId, scope.clinicId),
              eq(bookingPhoneMatches.appointmentId, match.appointmentId),
              eq(bookingPhoneMatches.status, "pending"),
              ne(bookingPhoneMatches.id, match.id),
            ),
          )
        await scope.orm.insert(auditLog).values({
          id: newId(),
          clinicId: scope.clinicId,
          actorId: scope.userId,
          entity: "appointment",
          entityId: match.appointmentId,
          action: "update",
          diffJson: {
            source: "reception_phone_match_link",
            matchId: match.id,
            fromPatientId: match.newPatientId,
            toPatientId: match.matchedPatientId,
          },
          createdAt: now,
        })
        return context.json({
          data: {
            id: match.id,
            status: "linked",
            appointmentId: match.appointmentId,
            patientId: match.matchedPatientId,
          },
        })
      }

      await scope.orm
        .update(bookingPhoneMatches)
        .set({
          status: "dismissed",
          resolvedBy: scope.userId,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(
          and(
            eq(bookingPhoneMatches.clinicId, scope.clinicId),
            eq(bookingPhoneMatches.id, match.id),
          ),
        )
      await scope.orm.insert(auditLog).values({
        id: newId(),
        clinicId: scope.clinicId,
        actorId: scope.userId,
        entity: "appointment",
        entityId: match.appointmentId,
        action: "update",
        diffJson: {
          source: "reception_phone_match_dismiss",
          matchId: match.id,
        },
        createdAt: now,
      })
      return context.json({
        data: {
          id: match.id,
          status: "dismissed",
          appointmentId: match.appointmentId,
          patientId: match.newPatientId,
        },
      })
    }),
  )
}
