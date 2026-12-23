import type { Transaction } from "@clinic-os/db/db"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { patients } from "@clinic-os/db/schema/patients"
import { appointments, schedules } from "@clinic-os/db/schema/scheduling"
import { services } from "@clinic-os/db/schema/services"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import type { Id } from "@clinic-os/shared/base"
import type { Role } from "@clinic-os/shared/permissions"
import type { Hono } from "hono"
import { createApp } from "../../app.ts"
import type { HttpEnv } from "../../lib/http.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"

// Synthetic two-clinic data shared by the engagement feature tests.
export const fid = (n: number): Id =>
  `018f7f0f-0000-7000-8000-${n.toString(16).padStart(12, "0")}`

export const ORIGIN = "https://clinic.example.test"
export const config: AuthConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-engagement-secret-32-chars-x",
}
const PASSWORD = "Synthetic-engagement-password-123"

const DAY_MS = 24 * 60 * 60_000
export const FUTURE_DATE = new Date(Date.now() + 30 * DAY_MS)
  .toISOString()
  .slice(0, 10)
export const at = (time: string): string => `${FUTURE_DATE}T${time}:00.000Z`

export interface ClinicIds {
  readonly clinic: Id
  readonly branch: Id
  readonly provider: Id
  readonly service: Id
  readonly patient: Id
  readonly appointment: Id
}

const clinicIds = (base: number): ClinicIds => ({
  clinic: fid(base + 1),
  branch: fid(base + 2),
  provider: fid(base + 3),
  service: fid(base + 4),
  patient: fid(base + 5),
  appointment: fid(base + 6),
})

export const A = clinicIds(0xa000)
export const B = clinicIds(0xb000)

export type Person = "owner" | "doctor" | "secretary" | "accountant" | "ownerB"

export interface Fixture {
  readonly db: TestDatabase
  readonly app: Hono<HttpEnv>
  readonly users: Record<Person, Id>
  request(
    who: Person | null,
    path: string,
    body?: unknown,
    method?: string,
  ): Promise<Response>
}

export function inClinic<T>(
  db: TestDatabase,
  clinicId: Id,
  run: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.database.transaction(async (tx) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", clinicId)
    return run(tx)
  })
}

export async function createFixture(
  mount: (app: Hono<HttpEnv>, db: TestDatabase) => void,
): Promise<Fixture> {
  const db = await createTestDatabase()
  const users = {} as Record<Person, Id>
  const cookies = {} as Record<Person, string>
  const people: Person[] = [
    "owner",
    "doctor",
    "secretary",
    "accountant",
    "ownerB",
  ]
  await db.database.transaction(async (tx) => {
    await tx.setRole("clinic_auth")
    for (const person of people) {
      const identity = await createIdentity(tx, config, {
        name: `مستخدم تجريبي ${person}`,
        email: `engagement-${person.toLowerCase()}@example.test`,
        password: PASSWORD,
      })
      const signed = await signIn(
        tx,
        config,
        { email: identity.email, password: PASSWORD },
        new Headers({ origin: ORIGIN }),
      )
      users[person] = identity.id
      cookies[person] = signed.cookies
        .map((cookie) => cookie.split(";", 1)[0] ?? "")
        .join("; ")
    }
  })

  const seed = async (
    ids: ClinicIds,
    base: number,
    members: readonly (readonly [Person, Role])[],
  ) => {
    await inClinic(db, ids.clinic, async (tx) => {
      await tx.orm.insert(clinics).values({
        id: ids.clinic,
        name: `عيادة تجريبية ${base}`,
        slug: `engagement-${base}`,
      })
      await tx.orm.insert(memberships).values(
        members.map(([person, role], index) => ({
          id: fid(base + 100 + index),
          clinicId: ids.clinic,
          userId: users[person],
          role,
        })),
      )
      await tx.orm
        .insert(branches)
        .values({ id: ids.branch, clinicId: ids.clinic, name: "فرع تجريبي" })
      await tx.orm.insert(providers).values({
        id: ids.provider,
        clinicId: ids.clinic,
        userId: users[members[0]?.[0] ?? "owner"],
        displayName: "طبيب تجريبي",
      })
      await tx.orm.insert(services).values({
        id: ids.service,
        clinicId: ids.clinic,
        nameAr: "كشف تجريبي",
        kind: "consultation",
        durationMin: 30,
        pricePiastres: 12000,
      })
      await tx.orm.insert(schedules).values(
        [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
          id: fid(base + 200 + weekday),
          clinicId: ids.clinic,
          providerId: ids.provider,
          branchId: ids.branch,
          weekday,
          startTime: "08:00",
          endTime: "20:00",
          slotMin: 30,
        })),
      )
      await tx.orm.insert(patients).values({
        id: ids.patient,
        clinicId: ids.clinic,
        fullName: "مريض تجريبي أ",
        fullNameNormalized: "مريض تجريبي ا",
        sex: "unknown",
        phoneE164: "+201000000000",
      })
      await tx.orm.insert(appointments).values({
        id: ids.appointment,
        clinicId: ids.clinic,
        patientId: ids.patient,
        providerId: ids.provider,
        serviceId: ids.service,
        branchId: ids.branch,
        startsAt: at("09:00"),
        endsAt: at("09:30"),
        status: "booked",
        source: "phone",
        bookingCode: `ENG${String(base).padStart(9, "0")}`,
      })
    })
  }
  await seed(A, 0xa000, [
    ["owner", "owner"],
    ["doctor", "doctor"],
    ["secretary", "secretary"],
    ["accountant", "accountant"],
  ])
  await seed(B, 0xb000, [["ownerB", "owner"]])

  const app = createApp({
    logger: () => {},
    auth: { database: db.database, config },
    mountFeatures: (target) => mount(target, db),
  })

  return {
    db,
    app,
    users,
    async request(who, path, body, method) {
      return app.request(path, {
        method: method ?? (body === undefined ? "GET" : "POST"),
        headers: {
          origin: ORIGIN,
          ...(who === null ? {} : { cookie: cookies[who] }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    },
  }
}
