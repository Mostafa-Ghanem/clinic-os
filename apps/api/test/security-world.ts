import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { createApp } from "../src/app.ts"
import { createBookingRuntimeAdapters } from "../src/lanes/booking.ts"
import type { RequestLogEntry } from "../src/lib/http.ts"
import { createIdentity, signIn } from "../src/modules/auth/instance.ts"
import type { BookingSetup } from "../src/modules/booking/routes.ts"
import { createFakeCallbackVerifier } from "../src/modules/messaging/channels.ts"

export const ORIGIN = "https://clinic.example.test"
const PASSWORD = "SyntheticPassword123!"
const RELAY = "10.0.0.1"
const authConfig = {
  trustedOrigin: ORIGIN,
  secret: "synthetic-world-auth-secret-32-chars",
}

export const worldId = (n: number) =>
  `018f3f0f-0000-7000-8000-${String(n).padStart(12, "0")}`

// Slots sit a week ahead, at 10:00 UTC onward, so they stay inside the seeded
// Cairo schedule in both winter and summer time.
const slotDay = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)
export const slotAt = (index: number) =>
  new Date(
    Date.parse(`${slotDay}T10:00:00.000Z`) + index * 30 * 60_000,
  ).toISOString()

export interface WorldUser {
  readonly id: string
  readonly cookie: string
}

export interface WorldClinic {
  readonly clinic: string
  readonly slug: string
  readonly branch: string
  readonly provider: string
  readonly service: string
}

export interface WorldResponse {
  readonly status: number
  readonly data: Record<string, unknown>
  readonly body: unknown
  readonly headers: Headers
}

export interface WorldOptions {
  readonly depositPiastres?: number
  readonly bookingMode?: "instant" | "approval"
  readonly booking?: Partial<BookingSetup>
}

// Two synthetic clinics behind one trusted relay, driven through the real app.
export async function createSecurityWorld(options: WorldOptions = {}) {
  const db: TestDatabase = await createTestDatabase()
  const query = <Row extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ) => db.admin.query<Row>(sql, params)

  const createUser = async (name: string): Promise<WorldUser> => {
    const email = `${name}@example.test`
    const user = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return createIdentity(tx, authConfig, { name, email, password: PASSWORD })
    })
    const session = await db.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      return signIn(
        tx,
        authConfig,
        { email, password: PASSWORD },
        new Headers(),
      )
    })
    return { id: user.id, cookie: session.cookies[0]?.split(";")[0] ?? "" }
  }

  const seedClinic = async (
    base: number,
    slug: string,
    members: readonly (readonly [string, string])[],
    doctor: string,
  ): Promise<WorldClinic> => {
    const clinic = worldId(base)
    const branch = worldId(base + 10)
    const provider = worldId(base + 11)
    const service = worldId(base + 12)
    await query(
      `INSERT INTO clinics (id, name, slug, published, booking_mode, deposit_piastres)
       VALUES ($1, $2, $2, true, $3, $4)`,
      [
        clinic,
        slug,
        options.bookingMode ?? "instant",
        options.depositPiastres ?? 0,
      ],
    )
    for (const [index, [user, role]] of members.entries()) {
      await query(
        "INSERT INTO memberships (id, clinic_id, user_id, role) VALUES ($1, $2, $3, $4)",
        [worldId(base + 1 + index), clinic, user, role],
      )
    }
    await query(
      "INSERT INTO branches (id, clinic_id, name) VALUES ($1, $2, 'فرع')",
      [branch, clinic],
    )
    await query(
      "INSERT INTO providers (id, clinic_id, user_id, display_name) VALUES ($1, $2, $3, 'طبيب')",
      [provider, clinic, doctor],
    )
    await query(
      `INSERT INTO services (id, clinic_id, name_ar, kind, duration_min, price_piastres, online_visible)
       VALUES ($1, $2, 'كشف', 'consultation', 30, 10000, true)`,
      [service, clinic],
    )
    for (let weekday = 1; weekday <= 7; weekday += 1) {
      await query(
        `INSERT INTO schedules (id, clinic_id, provider_id, branch_id, weekday, start_time, end_time, slot_min)
         VALUES ($1, $2, $3, $4, $5, '08:00', '20:00', 30)`,
        [worldId(base + 20 + weekday), clinic, provider, branch, weekday],
      )
    }
    return { clinic, slug, branch, provider, service }
  }

  const users = {
    owner: await createUser("owner"),
    secretary: await createUser("secretary"),
    doctor: await createUser("doctor"),
    ownerB: await createUser("ownerb"),
  }
  const clinicA = await seedClinic(
    100,
    "clinic-a",
    [
      [users.owner.id, "owner"],
      [users.secretary.id, "secretary"],
      [users.doctor.id, "doctor"],
    ],
    users.doctor.id,
  )
  const clinicB = await seedClinic(
    200,
    "clinic-b",
    [[users.ownerB.id, "owner"]],
    users.ownerB.id,
  )

  const time = { offsetMs: 0 }
  const clock = () => new Date(Date.now() + time.offsetMs)
  const sms: { phoneE164: string; code: string }[] = []
  const logs: RequestLogEntry[] = []
  const adapters = createBookingRuntimeAdapters({
    syntheticMode: true,
    depositEnabled: true,
    clock,
  })
  const verifier = createFakeCallbackVerifier(
    "synthetic-callback-hmac-secret-32-chars!",
    new Map([
      [clinicA.clinic, clinicA.clinic],
      [clinicB.clinic, clinicB.clinic],
    ]),
  )
  const trustedRelays = new Set([RELAY])
  const app = createApp({
    logger: (entry) => logs.push(entry),
    auth: {
      database: db.database,
      config: {
        ...authConfig,
        bootstrapToken: "bootstrap-token-synthetic-32-characters",
      },
      trustedRelays,
    },
    booking: {
      database: db.database,
      secret: "synthetic-booking-limit-secret-32-chars!",
      otpSecret: Buffer.alloc(32, 7),
      trustedRelays,
      clock,
      sms: {
        synthetic: true,
        async send(message) {
          sms.push(message)
          return { providerMessageId: `code-${sms.length}` }
        },
      },
      bookingPorts: adapters.bookingPorts,
      managePorts: adapters.managePorts,
      ...options.booking,
    },
    messagingCallbacks: { database: db.database, verifier, clock },
  })

  const call = async (
    method: string,
    path: string,
    input: {
      readonly body?: unknown
      readonly ip?: string
      readonly user?: WorldUser
      readonly headers?: Readonly<Record<string, string>>
    } = {},
  ): Promise<WorldResponse> => {
    const response = await app.request(
      path,
      {
        method,
        headers: {
          "content-type": "application/json",
          "x-real-ip": input.ip ?? "198.51.100.1",
          ...(input.user === undefined
            ? {}
            : { cookie: input.user.cookie, origin: ORIGIN }),
          ...input.headers,
        },
        ...(input.body === undefined
          ? {}
          : {
              body:
                typeof input.body === "string"
                  ? input.body
                  : JSON.stringify(input.body),
            }),
      },
      { incoming: { socket: { remoteAddress: RELAY } } },
    )
    const text = await response.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      // Not every response is JSON; the raw text is enough for assertions.
    }
    const data =
      typeof body === "object" && body !== null && "data" in body
        ? (body.data as Record<string, unknown>)
        : {}
    return { status: response.status, data, body, headers: response.headers }
  }

  const requestCode = (phone: string, ip: string, slug = clinicA.slug) =>
    call("POST", `/v1/public/clinics/${slug}/challenges`, {
      ip,
      body: { phoneE164: phone },
    })

  const submitBooking = (
    phone: string,
    challenge: { readonly handle: string; readonly code: string },
    startsAt: string,
    ip: string,
    clinic: WorldClinic = clinicA,
  ) =>
    call("POST", `/v1/public/clinics/${clinic.slug}/bookings`, {
      ip,
      body: {
        fullName: `مريض تجريبي ${phone.slice(-3)}`,
        phoneE164: phone,
        challengeHandle: challenge.handle,
        code: challenge.code,
        branchId: clinic.branch,
        providerId: clinic.provider,
        serviceId: clinic.service,
        startsAt,
        reminderOptIn: true,
      },
    })

  const book = async (
    phone: string,
    startsAt: string,
    ip = "198.51.100.50",
  ) => {
    const challenge = await requestCode(phone, ip)
    if (challenge.status !== 200) return challenge
    return submitBooking(
      phone,
      {
        handle: String(challenge.data.challengeHandle),
        code: sms.at(-1)?.code ?? "",
      },
      startsAt,
      ip,
    )
  }

  return {
    db,
    query,
    users,
    clinicA,
    clinicB,
    time,
    clock,
    sms,
    logs,
    verifier,
    adapters,
    app,
    call,
    requestCode,
    submitBooking,
    book,
    close: () => db.close(),
  }
}

export type SecurityWorld = Awaited<ReturnType<typeof createSecurityWorld>>
