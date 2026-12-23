import { createHash, randomBytes } from "node:crypto"
import { existsSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createDatabase, type Database, openPglite } from "@clinic-os/db/db"
import { runMigrations } from "@clinic-os/db/migrate"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { memberships, users } from "@clinic-os/db/schema/staff"
import {
  branchCreateSchema,
  scheduleSchema,
} from "@clinic-os/shared/administration"
import {
  appointmentCreateSchema,
  appointmentStatusSchema,
} from "@clinic-os/shared/appointments"
import {
  chargeCreateSchema,
  expenseCreateSchema,
  paymentCreateSchema,
} from "@clinic-os/shared/billing"
import { bookingSettingsUpdateSchema } from "@clinic-os/shared/booking-settings"
import { cairoDate, resolveCairoMinute } from "@clinic-os/shared/free-slots"
import { allergyCreateSchema } from "@clinic-os/shared/patient-records"
import { patientCreateSchema } from "@clinic-os/shared/patients"
import { prescriptionPutSchema } from "@clinic-os/shared/prescriptions"
import { serviceCreateSchema } from "@clinic-os/shared/services"
import { visitCreateSchema, visitPatchSchema } from "@clinic-os/shared/visits"
import { and, asc, eq } from "drizzle-orm"
import { v7 as uuidv7 } from "uuid"
import { type TenantContext, withTenant } from "../lib/tenancy.ts"
import {
  appendEvent,
  enqueue,
  enter,
  finish,
} from "../modules/appointments/mutation-repo.ts"
import { insertAppointment } from "../modules/appointments/repo.ts"
import {
  createAppointmentsService,
  generateBookingCode,
} from "../modules/appointments/service.ts"
import { type AuthConfig, createIdentity } from "../modules/auth/instance.ts"
import {
  insertMembership,
  insertProvider,
} from "../modules/auth/invite-repo.ts"
import { registerOwner } from "../modules/auth/owner.ts"
import { defaultReceiptNumber } from "../modules/billing/routes.ts"
import { createBillingService } from "../modules/billing/service.ts"
import { createCashboxService } from "../modules/cashbox/service.ts"
import { createSettingsService as createBookingSettingsService } from "../modules/messaging/settings-service.ts"
import { createPatientHealthService } from "../modules/patient-health/service.ts"
import { createPatientsService } from "../modules/patients/service.ts"
import { putPrescription } from "../modules/prescriptions/service.ts"
import { createServicesService } from "../modules/services/service.ts"
import { createSettingsService } from "../modules/settings/service.ts"
import { createVisitsService } from "../modules/visits/service.ts"
import { createWorkingHoursService } from "../modules/working-hours/service.ts"

// Synthetic demo data for a local, PGlite-backed clinic. Nothing here sends a
// message: reminders stay disabled and the post-run check counts the outbox.

export const SEED_CLINIC_SLUG = "demo-clinic-seed"
export const SEED_EMAIL_DOMAIN = "demo.invalid"
const CLINIC_NAME = "عيادة تجريبية"
const DAY_MS = 86_400_000
const HISTORY_DAYS = 35
const DEFAULT_ORIGIN = "http://127.0.0.1:5173"
const MIN_SECRET_LENGTH = 32

export class SeedRefusal extends Error {}

export interface SeedEnvironment {
  readonly [name: string]: string | undefined
}

export interface SeedInput {
  readonly dataDir: string | undefined
  readonly env: SeedEnvironment
  readonly now?: () => Date
}

export interface SeedCredential {
  readonly role: string
  readonly email: string
  readonly password: string
}

export interface SeedCounts {
  readonly patients: number
  readonly appointments: number
  readonly visits: number
  readonly prescriptions: number
  readonly charges: number
  readonly payments: number
  readonly expenses: number
  readonly closedCashboxDays: number
}

export type SeedOutcome =
  | { readonly status: "already-seeded" }
  | {
      readonly status: "created"
      readonly clinicId: string
      readonly credentials: readonly SeedCredential[]
      readonly counts: SeedCounts
    }

interface StaffSpec {
  readonly key: string
  readonly role: "doctor" | "secretary" | "nurse" | "accountant"
  readonly name: string
}

const STAFF: readonly StaffSpec[] = [
  { key: "doctor1", role: "doctor", name: "د. أحمد السيد" },
  { key: "doctor2", role: "doctor", name: "د. نورهان حسين" },
  { key: "reception", role: "secretary", name: "منى الاستقبال" },
  { key: "nurse", role: "nurse", name: "هالة التمريض" },
  { key: "accountant", role: "accountant", name: "كريم الحسابات" },
]

const MALE_NAMES = [
  "أحمد",
  "محمد",
  "محمود",
  "مصطفى",
  "علي",
  "حسن",
  "يوسف",
  "عمر",
  "خالد",
  "كريم",
  "إبراهيم",
  "سامي",
  "طارق",
  "ياسر",
  "وليد",
  "رامي",
  "عادل",
  "هاني",
  "شريف",
  "مدحت",
]
const FEMALE_NAMES = [
  "فاطمة",
  "منى",
  "نورهان",
  "ياسمين",
  "سارة",
  "هدى",
  "أمينة",
  "ريم",
  "دعاء",
  "إيمان",
  "هبة",
  "نادية",
  "سهير",
  "رانيا",
  "مريم",
  "آية",
  "شيماء",
  "نهى",
  "غادة",
  "سلمى",
]
const FAMILY_NAMES = [
  "السيد",
  "عبد الرحمن",
  "حسين",
  "فهمي",
  "الشناوي",
  "البدوي",
  "عبد الله",
  "رمضان",
  "كامل",
  "صبري",
]
const PAYMENT_METHODS = [
  "cash",
  "card",
  "instapay",
  "transfer",
  "wallet",
] as const
const BLOOD_GROUPS = ["A+", "O+", "B+", "AB+", "O-"] as const

const pad = (value: number, width: number) => String(value).padStart(width, "0")

// Deterministic RFC 4122 v4-shaped key so a repeated label reuses the same request.
export function requestKey(label: string): string {
  const hex = createHash("sha256")
    .update(`clinic-os-demo-seed:${label}`)
    .digest("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

function shiftInstant(instant: string, minutes: number): string {
  return new Date(Date.parse(instant) + minutes * 60_000).toISOString()
}

function instantAt(date: string, time: string): string {
  const instant = resolveCairoMinute(date, time)
  if (instant === null) throw new Error(`no instant for ${date} ${time}`)
  return instant
}

interface CompletedVisit {
  readonly appointmentId: string
  readonly patientId: string
  readonly providerKey: string
  readonly providerId: string
  readonly startsAt: string
}

function weekdayOf(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay()
}

// Friday is the weekend in this clinic's schedule; demo days skip it.
function workingDates(now: Date, offsets: readonly number[]): string[] {
  return offsets
    .map((offset) =>
      cairoDate(new Date(now.getTime() + offset * DAY_MS).toISOString()),
    )
    .filter((date) => weekdayOf(date) !== 5)
}

// Refuses anything that could reach a production or non-local database.
export function assertLocalTarget(input: SeedInput): {
  dataDir: string
  authSecret: string
  origin: string
} {
  const { env, dataDir } = input
  if (env.NODE_ENV === "production")
    throw new SeedRefusal("refused: NODE_ENV is production")
  if (env.CLINIC_DB_MODE !== undefined && env.CLINIC_DB_MODE !== "pglite") {
    throw new SeedRefusal("refused: only the local PGlite mode is supported")
  }
  if (env.CLINIC_DATABASE_URL !== undefined && env.CLINIC_DATABASE_URL !== "") {
    throw new SeedRefusal(
      "refused: CLINIC_DATABASE_URL is set; seeding is local-only",
    )
  }
  if (
    dataDir === undefined ||
    dataDir === "" ||
    /^[a-z][a-z0-9+.-]+:\/\//i.test(dataDir)
  ) {
    throw new SeedRefusal("refused: pass --data-dir with a local folder path")
  }
  const origin = env.CLINIC_ORIGIN ?? DEFAULT_ORIGIN
  const url = new URL(origin)
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(url.hostname)
  ) {
    throw new SeedRefusal("refused: CLINIC_ORIGIN must be a local http origin")
  }
  const authSecret = env.CLINIC_AUTH_SECRET ?? ""
  if (Array.from(authSecret).length < MIN_SECRET_LENGTH) {
    throw new SeedRefusal(
      "refused: set CLINIC_AUTH_SECRET (32+ characters) to match the local server",
    )
  }
  return { dataDir: resolve(dataDir), authSecret, origin: url.origin }
}

// PGlite would unpack a new database beside whatever a mistyped folder holds.
function assertDatabaseFolder(dataDir: string): void {
  if (!existsSync(dataDir) || readdirSync(dataDir).length === 0) return
  if (!existsSync(join(dataDir, "PG_VERSION")))
    throw new SeedRefusal("refused: the folder holds files, not a database")
}

// Decides whether the database is empty (seed it) or already holds exactly this demo clinic.
// Runs before any migration, so a refused database is left as it was found.
async function readGuard(database: Database): Promise<"empty" | "seeded"> {
  const found = await database.transaction((tx) =>
    tx.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public'",
    ),
  )
  const tables = new Set(found.rows.map((row) => row.name))
  if (tables.size === 0) return "empty"
  if (!["clinics", "memberships", "users"].every((name) => tables.has(name)))
    throw new SeedRefusal("refused: database holds tables of another kind")
  const rows = await database.transaction((tx) =>
    tx.orm
      .select({ slug: clinics.slug, email: users.email })
      .from(clinics)
      .leftJoin(
        memberships,
        and(
          eq(memberships.clinicId, clinics.id),
          eq(memberships.role, "owner"),
        ),
      )
      .leftJoin(users, eq(users.id, memberships.userId)),
  )
  const userCount = await database.transaction((tx) =>
    tx.orm.select({ id: users.id }).from(users),
  )
  if (rows.length === 0) {
    if (userCount.length > 0)
      throw new SeedRefusal(
        "refused: database holds users this seed did not create",
      )
    return "empty"
  }
  const ownedBySeed =
    rows.length === 1 &&
    rows[0]?.slug === SEED_CLINIC_SLUG &&
    rows[0]?.email === `owner@${SEED_EMAIL_DOMAIN}`
  if (ownedBySeed && userCount.length === STAFF.length + 1) return "seeded"
  throw new SeedRefusal(
    "refused: database holds a clinic this seed did not create",
  )
}

export async function runDemoSeed(input: SeedInput): Promise<SeedOutcome> {
  const target = assertLocalTarget(input)
  const config: AuthConfig = {
    trustedOrigin: target.origin,
    secret: target.authSecret,
  }
  assertDatabaseFolder(target.dataDir)
  const client = await openPglite(target.dataDir)
  const database = createDatabase({ mode: "pglite", client })
  try {
    const state = await readGuard(database)
    await runMigrations({ mode: "pglite", client })
    if (state === "seeded") return { status: "already-seeded" }
    return await seedFresh(database, config, input.now ?? (() => new Date()))
  } finally {
    await database.close()
  }
}

async function seedFresh(
  database: Database,
  config: AuthConfig,
  now: () => Date,
): Promise<SeedOutcome> {
  const credentials: SeedCredential[] = []
  const password = (): string => randomBytes(18).toString("base64url")
  const ownerPassword = password()
  const owner = await registerOwner(database, config, {
    name: "مالك العيادة التجريبية",
    email: `owner@${SEED_EMAIL_DOMAIN}`,
    password: ownerPassword,
    clinicName: CLINIC_NAME,
    clinicSlug: SEED_CLINIC_SLUG,
  })
  credentials.push({
    role: "owner",
    email: `owner@${SEED_EMAIL_DOMAIN}`,
    password: ownerPassword,
  })

  const userIds: Record<string, string> = { owner: owner.userId }
  const providerIds: Record<string, string> = {}
  for (const spec of STAFF) {
    const staffPassword = password()
    const email = `${spec.key}@${SEED_EMAIL_DOMAIN}`
    const identity = await database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const created = await createIdentity(tx, config, {
        name: spec.name,
        email,
        password: staffPassword,
      })
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", owner.clinicId)
      const createdAt = now().toISOString()
      await insertMembership(tx.orm, {
        id: uuidv7(),
        clinicId: owner.clinicId,
        userId: created.id,
        role: spec.role,
        createdAt,
      })
      if (spec.role === "doctor") {
        const providerId = uuidv7()
        await insertProvider(tx.orm, {
          id: providerId,
          clinicId: owner.clinicId,
          userId: created.id,
          displayName: spec.name,
          createdAt,
        })
        providerIds[spec.key] = providerId
      }
      return created
    })
    userIds[spec.key] = identity.id
    credentials.push({ role: spec.role, email, password: staffPassword })
  }

  const as = <T>(
    userKey: string,
    run: (scope: TenantContext) => Promise<T>,
  ): Promise<T> =>
    withTenant(database, owner.clinicId, userIds[userKey] ?? owner.userId, run)
  const clock = () => now()
  const settings = createSettingsService({ clock, newId: () => uuidv7() })
  const hours = createWorkingHoursService({ clock, newId: () => uuidv7() })
  const servicesSvc = createServicesService({ clock, newId: () => uuidv7() })
  // Patients were registered before the history window, so records never predate their patient.
  const historyStartIso = shiftInstant(
    now().toISOString(),
    -(HISTORY_DAYS + 30) * 24 * 60,
  )
  const patients = createPatientsService({
    clock: () => new Date(historyStartIso),
    newId: () => uuidv7(),
  })
  const appts = createAppointmentsService({ clock, newId: () => uuidv7() })
  // Today's plan runs ahead of an early seed; nothing may be recorded in the future.
  const reached = (instant: string) =>
    instant < now().toISOString() ? instant : now().toISOString()
  // Services built on an injected clock, so each record carries the instant it belongs to.
  const bundleAt = (instant: string) => {
    const at = () => new Date(reached(instant))
    return {
      visits: createVisitsService({ clock: at, newId: () => uuidv7() }),
      billing: createBillingService({
        clock: at,
        newId: () => uuidv7(),
        receiptNumber: defaultReceiptNumber,
      }),
      cashbox: createCashboxService({ clock: at, newId: () => uuidv7() }),
      rx: { clock: at, newId: () => uuidv7() },
    }
  }

  // Branches, schedules and services.
  const branchId = await as("owner", async (scope) => {
    const [main] = await scope.orm
      .select({ id: branches.id })
      .from(branches)
      .where(eq(branches.clinicId, scope.clinicId))
      .orderBy(asc(branches.createdAt))
      .limit(1)
    if (main === undefined) throw new Error("default branch missing")
    await settings.patchBranch(scope, main.id, { name: "الفرع الرئيسي" })
    await settings.createBranch(
      scope,
      branchCreateSchema.parse({
        name: "فرع المعادي",
        address: "المعادي، القاهرة (بيانات تجريبية)",
      }),
    )
    // Published, so the public booking page opens. Reminders stay off.
    await createBookingSettingsService({ clock, newId: () => uuidv7() }).put(
      scope,
      bookingSettingsUpdateSchema.parse({
        published: true,
        publicBio: "عيادة تجريبية ببيانات غير حقيقية",
        bookingMode: "instant",
        depositPiastres: 0,
        remindersEnabled: false,
        reminderChannel: "chat",
        smsFallback: false,
        templates: [
          {
            kind: "booking_confirmation",
            locale: "ar",
            body: "تم تأكيد موعدك في {{clinicName}} يوم {{cairoDate}} الساعة {{cairoTime}}. رمز الحجز {{bookingCode}}",
            variables: ["clinicName", "cairoDate", "cairoTime", "bookingCode"],
          },
        ],
      }),
    )
    return main.id
  })
  for (const key of Object.keys(providerIds)) {
    for (const weekday of [1, 2, 3, 4, 6, 7]) {
      await as("owner", (scope) =>
        hours.createSchedule(
          scope,
          scheduleSchema.parse({
            providerId: providerIds[key],
            branchId,
            weekday,
            startTime: "09:00",
            endTime: "15:00",
            slotMin: 30,
          }),
        ),
      )
    }
  }
  const serviceIds: string[] = []
  const serviceSpecs = [
    {
      nameAr: "كشف عام",
      nameEn: "General consultation",
      kind: "consultation",
      durationMin: 30,
      pricePiastres: 15000,
      onlineVisible: true,
    },
    {
      nameAr: "متابعة",
      nameEn: "Follow-up",
      kind: "follow_up",
      durationMin: 20,
      pricePiastres: 10000,
      onlineVisible: true,
    },
    {
      nameAr: "إجراء صغير",
      nameEn: "Minor procedure",
      kind: "procedure",
      durationMin: 30,
      pricePiastres: 45000,
      onlineVisible: false,
    },
  ] as const
  for (const spec of serviceSpecs) {
    const created = await as("owner", (scope) =>
      servicesSvc.create(
        scope,
        serviceCreateSchema.parse({
          ...spec,
          providerIds: Object.values(providerIds),
        }),
      ),
    )
    serviceIds.push(created.id)
  }
  const consultId = serviceIds[0] ?? ""
  const doctors = [
    { key: "doctor1", providerId: providerIds.doctor1 ?? "" },
    { key: "doctor2", providerId: providerIds.doctor2 ?? "" },
  ]

  // Patients: 40 synthetic records with fake +2010 numbers and 0-prefixed national IDs.
  const patientIds: string[] = []
  for (let index = 0; index < 40; index += 1) {
    const female = index % 2 === 1
    const first = female
      ? FEMALE_NAMES[((index - 1) / 2) % FEMALE_NAMES.length]
      : MALE_NAMES[(index / 2) % MALE_NAMES.length]
    const created = await as("reception", (scope) =>
      patients.create(
        scope,
        patientCreateSchema.parse({
          fullName: `${first} ${FAMILY_NAMES[index % FAMILY_NAMES.length]}`,
          sex: female ? "female" : "male",
          birthDate: `${1962 + ((index * 37) % 45)}-${pad((index % 12) + 1, 2)}-${pad((index % 27) + 1, 2)}`,
          phoneE164: `+2010${pad(index + 1, 8)}`,
          nationalId: `${"0".repeat(11)}${pad(index + 1, 3)}`,
          address: `شارع تجريبي ${index + 1}، القاهرة`,
          bloodGroup: BLOOD_GROUPS[index % BLOOD_GROUPS.length],
          emergencyContact: {
            name: "قريب تجريبي",
            phoneE164: `+2011${pad(index + 1, 8)}`,
          },
        }),
      ),
    )
    patientIds.push(created.id)
  }

  // A third have a recorded allergy, a third none known, and the rest were never asked.
  const health = createPatientHealthService({
    clock: () => new Date(historyStartIso),
    newId: () => uuidv7(),
  })
  for (const [index, patientId] of patientIds.entries()) {
    if (index % 3 === 0) {
      await as("doctor1", (scope) =>
        health.addAllergy(
          scope,
          patientId,
          allergyCreateSchema.parse({
            substanceText: "بنسلين (بيانات تجريبية)",
            reaction: "طفح جلدي",
            severity: "severe",
          }),
        ),
      )
    } else if (index % 3 === 1) {
      await as("doctor1", (scope) =>
        health.setAllergyStatus(scope, patientId, "none_known"),
      )
    }
  }

  // Upcoming: bookable slots through the appointment service, then transitions.
  let patientCursor = 0
  const nextPatient = () =>
    patientIds[patientCursor++ % patientIds.length] ?? ""
  let appointmentCount = 0
  for (const date of workingDates(now(), [1, 2, 3, 4, 5, 6, 7, 8])) {
    for (const doctor of doctors) {
      const slots = await as("reception", (scope) =>
        appts.slots(scope, {
          date,
          branchId,
          providerId: doctor.providerId,
          serviceId: consultId,
        }),
      )
      for (const [position, slot] of slots.slice(0, 3).entries()) {
        const created = await as("reception", (scope) =>
          appts.create(
            scope,
            appointmentCreateSchema.parse({
              patientId: nextPatient(),
              providerId: doctor.providerId,
              branchId,
              serviceId: consultId,
              startsAt: slot.startsAt,
              source: position === 0 ? "phone" : "walk_in",
            }),
          ),
        )
        appointmentCount += 1
        if (position === 0) {
          await as("reception", (scope) =>
            appts.patch(scope, created.id, {
              action: "transition",
              status: "confirmed",
            }),
          )
        } else if (position === 2 && created.status === "booked") {
          await as("reception", (scope) =>
            appts.patch(scope, created.id, {
              action: "transition",
              status: "cancelled",
            }),
          )
        }
      }
    }
  }

  // Past and same-day rows: the booking service refuses past starts, so these use the appointment repository.
  // Each row is booked the day before it starts; every later record is dated to the appointment's Cairo day.
  const historical = async (
    patientId: string,
    providerId: string,
    startsAt: string,
    status: string,
  ): Promise<string> => {
    const parsedStatus = appointmentStatusSchema.parse(status)
    const id = uuidv7()
    const endsAt = shiftInstant(startsAt, 30)
    const createdAt = shiftInstant(startsAt, -24 * 60)
    await as("reception", async (scope) => {
      await insertAppointment(scope, {
        id,
        patientId,
        providerId,
        branchId,
        serviceId: consultId,
        roomId: null,
        startsAt,
        endsAt,
        status: parsedStatus,
        source: "walk_in",
        bookingCode: generateBookingCode(),
        notes: null,
        createdAt,
        updatedAt: createdAt,
      })
      await appendEvent(scope, {
        id: uuidv7(),
        appointmentId: id,
        fromStatus: null,
        toStatus: parsedStatus,
        at: createdAt,
      })
      // Patients who came in hold a place in the waiting queue, as arrivals do.
      if (!["arrived", "in_room", "done"].includes(status)) return
      await enqueue(scope, {
        id: uuidv7(),
        appointmentId: id,
        now: reached(shiftInstant(startsAt, -10)),
      })
      if (status === "arrived") return
      await enter(scope, id, reached(startsAt))
      if (status === "done")
        await finish(scope, id, reached(shiftInstant(startsAt, 25)))
    })
    appointmentCount += 1
    return id
  }
  const pastDates = workingDates(
    now(),
    Array.from({ length: HISTORY_DAYS }, (_, index) => -(index + 1)),
  )
  const todayDate = cairoDate(now().toISOString())
  const ledgerDates = [...pastDates].reverse().concat(todayDate)
  const todayPlan: ReadonlyArray<readonly [string, string]> = [
    ["09:00", "done"],
    ["09:30", "in_room"],
    ["10:00", "arrived"],
    ["10:30", "no_show"],
    ["11:00", "cancelled"],
    ["15:00", "booked"],
    ["16:00", "confirmed"],
  ]
  const pastPlan: ReadonlyArray<readonly [string, string]> = [
    ["09:00", "done"],
    ["09:30", "done"],
    ["10:00", "no_show"],
    ["10:30", "done"],
    ["11:00", "cancelled"],
  ]
  const completedByDate = new Map<string, CompletedVisit[]>()
  for (const date of ledgerDates) {
    const plan = date === todayDate ? todayPlan : pastPlan
    for (const doctor of doctors) {
      for (const [time, status] of plan) {
        const startsAt = instantAt(date, time)
        const patientId = nextPatient()
        const id = await historical(
          patientId,
          doctor.providerId,
          startsAt,
          status,
        )
        if (status !== "done") continue
        const list = completedByDate.get(date) ?? []
        list.push({
          appointmentId: id,
          patientId,
          providerKey: doctor.key,
          providerId: doctor.providerId,
          startsAt,
        })
        completedByDate.set(date, list)
      }
    }
  }

  // Day ledger: one cashbox per day opened at 08:00, every record timed inside the appointment's day,
  // expenses at 16:00, and the drawer closed at 18:00 with counted cash equal to expected cash.
  // Today's drawer stays open as the live shift.
  let visitCount = 0
  let rxCount = 0
  let chargeCount = 0
  let paymentCount = 0
  let expenseCount = 0
  let closedCashboxDays = 0
  for (const [dayIndex, date] of ledgerDates.entries()) {
    const items = (completedByDate.get(date) ?? []).sort((left, right) =>
      left.startsAt.localeCompare(right.startsAt),
    )
    if (items.length === 0) continue
    const opened = await as("reception", (scope) =>
      bundleAt(instantAt(date, "08:00")).cashbox.open(scope, {
        branchId,
        openingPiastres: 50_000,
      }),
    )
    const drawerId = opened.id

    for (const [position, item] of items.entries()) {
      const visit = await as(item.providerKey, (scope) =>
        bundleAt(shiftInstant(item.startsAt, 5)).visits.create(
          scope,
          item.patientId,
          visitCreateSchema.parse({
            providerId: item.providerId,
            appointmentId: item.appointmentId,
          }),
        ),
      )
      visitCount += 1
      await as(item.providerKey, (scope) =>
        bundleAt(shiftInstant(item.startsAt, 10)).visits.patch(
          scope,
          item.patientId,
          visit.id,
          visitPatchSchema.parse({
            expectedVersion: visit.version,
            complaint:
              "ارتفاع في درجة الحرارة وسعال منذ يومين (بيانات تجريبية)",
            exam: "حلق محتقن، الرئتان صافيتان",
            plan: "راحة ومشروبات دافئة ومتابعة عند التدهور",
            vitals: {
              bpSys: 120,
              bpDia: 80,
              pulse: 76,
              tempC: "37.8",
              spo2: 98,
              weightKg: "78.50",
              heightCm: "170.0",
            },
            diagnoses: [
              {
                icd10Code: null,
                text: "التهاب الجهاز التنفسي العلوي (بيانات تجريبية)",
                isPrimary: true,
              },
            ],
          }),
        ),
      )
      if (position % 2 === 0) {
        await as(item.providerKey, (scope) =>
          putPrescription(
            scope,
            bundleAt(shiftInstant(item.startsAt, 12)).rx,
            item.patientId,
            visit.id,
            prescriptionPutSchema.parse({
              expectedUpdatedAt: null,
              advice: "شرب السوائل بكثرة والراحة",
              nextVisitDate: null,
              items: [
                {
                  drugId: null,
                  freeText: "باراسيتامول 500 مجم (بيانات تجريبية)",
                  dose: "قرص واحد",
                  frequency: "كل 8 ساعات",
                  duration: "5 أيام",
                  route: "فم",
                },
              ],
            }),
          ),
        )
        rxCount += 1
      }

      const charge = await as("reception", (scope) =>
        bundleAt(shiftInstant(item.startsAt, 15)).billing.createCharge(
          scope,
          item.patientId,
          chargeCreateSchema.parse({
            serviceId: consultId,
            appointmentId: item.appointmentId,
            discountPiastres: position % 6 === 0 ? 2000 : 0,
            requestKey: requestKey(`charge:${item.appointmentId}`),
          }),
        ),
      )
      chargeCount += 1
      if (position % 4 === 3) continue
      const method =
        PAYMENT_METHODS[position % PAYMENT_METHODS.length] ?? "cash"
      const amount =
        position % 4 === 2
          ? Math.floor(charge.netPiastres / 2)
          : charge.netPiastres
      await as("reception", (scope) =>
        bundleAt(shiftInstant(item.startsAt, 20)).billing.createPayment(
          scope,
          item.patientId,
          paymentCreateSchema.parse({
            branchId,
            chargeId: charge.id,
            amountPiastres: amount,
            method,
            reference: method === "cash" ? null : "مرجع تجريبي",
            cashboxId: method === "cash" ? drawerId : null,
            requestKey: requestKey(`payment:${item.appointmentId}`),
          }),
        ),
      )
      paymentCount += 1
    }

    if (dayIndex % 7 === 0) {
      await as("reception", (scope) =>
        bundleAt(instantAt(date, "16:00")).cashbox.addExpense(
          scope,
          drawerId,
          expenseCreateSchema.parse({
            category: "supplies",
            amountPiastres: 12_000,
            note: "مستلزمات تعقيم (بيانات تجريبية)",
            requestKey: requestKey(`expense:${date}`),
          }),
        ),
      )
      expenseCount += 1
    }

    if (date === todayDate) continue
    await as("reception", async (scope) => {
      const at = bundleAt(instantAt(date, "18:00")).cashbox
      const live = await at.current(scope, branchId)
      if (live === null) throw new Error("demo drawer missing before close")
      const closed = await at.close(scope, drawerId, {
        countedPiastres: live.expectedPiastres,
      })
      if (closed.cashbox.differencePiastres !== 0)
        throw new Error("demo drawer does not balance")
    })
    closedCashboxDays += 1
  }

  // Post-run check: no outbound message may exist, because nothing may be sent.
  const outbox = await database.transaction((tx) =>
    tx.orm.select({ id: outboundMessages.id }).from(outboundMessages),
  )
  if (outbox.length > 0)
    throw new Error(
      "demo seed produced outbound messages; refusing to continue",
    )

  return {
    status: "created",
    clinicId: owner.clinicId,
    credentials,
    counts: {
      patients: patientIds.length,
      appointments: appointmentCount,
      visits: visitCount,
      prescriptions: rxCount,
      charges: chargeCount,
      payments: paymentCount,
      expenses: expenseCount,
      closedCashboxDays,
    },
  }
}

export function formatCredentials(
  outcome: Extract<SeedOutcome, { status: "created" }>,
): string {
  const lines = [
    `Demo clinic created (${outcome.clinicId}). Passwords are shown once and not stored.`,
    ...outcome.credentials.map(
      (credential) =>
        `  ${credential.role.padEnd(11)} ${credential.email}  ${credential.password}`,
    ),
    `Counts: ${JSON.stringify(outcome.counts)}`,
  ]
  return lines.join("\n")
}

function readFlag(argv: readonly string[], name: string): string | undefined {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2)
  if (argv.includes("--help")) {
    console.log(
      "Usage: pnpm --filter @clinic-os/api demo:seed -- --data-dir <local PGlite folder>",
    )
    return
  }
  const outcome = await runDemoSeed({
    dataDir: readFlag(argv, "--data-dir"),
    env: process.env,
  })
  if (outcome.status === "already-seeded") {
    console.log(
      "Demo clinic already seeded; nothing changed. Passwords were shown on the first run only.",
    )
    return
  }
  console.log(formatCredentials(outcome))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error: unknown) => {
    if (error instanceof SeedRefusal) {
      console.error(error.message)
      process.exitCode = 2
      return
    }
    console.error("Demo seed failed")
    process.exitCode = 1
  })
}
