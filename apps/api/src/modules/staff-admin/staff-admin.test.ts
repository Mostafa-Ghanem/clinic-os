import type { Transaction } from "@clinic-os/db/db"
import { auditLog } from "@clinic-os/db/schema/audit"
import { clinics } from "@clinic-os/db/schema/locations"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import {
  adminStaffDtoSchema,
  staffDirectoryEntrySchema,
} from "@clinic-os/shared/administration"
import { type Id, idSchema } from "@clinic-os/shared/base"
import { and, eq } from "drizzle-orm"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createApp } from "../../app.ts"
import { type AuthConfig, createIdentity, signIn } from "../auth/instance.ts"
import { registerStaffAdminRoutes } from "./routes.ts"

const CLINIC_A = "018f0f0f-0000-7000-8000-00000000d001"
const CLINIC_B = "018f0f0f-0000-7000-8000-00000000d002"
const TRUSTED_ORIGIN = "https://clinic.example.test"
const PASSWORD = "Synthetic-staff-password-123"
const authConfig: AuthConfig = {
  trustedOrigin: TRUSTED_ORIGIN,
  secret: "synthetic-staff-admin-secret-with-32-characters",
}
const email = (local: string) =>
  `${local}${String.fromCharCode(64)}example.test`
const staffA = `/v1/clinics/${CLINIC_A}/staff`
const directoryA = `/v1/clinics/${CLINIC_A}/staff-directory`
const directoryB = `/v1/clinics/${CLINIC_B}/staff-directory`
const membershipPath = (id: string) => `${staffA}/${id}`

const ROLES = [
  "owner",
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const
type Key = (typeof ROLES)[number] | "outsider" | "ownerB"

const membershipOf = (role: (typeof ROLES)[number]) =>
  `018f0f0f-0000-7000-8000-00000000d1${String(ROLES.indexOf(role) + 10)}`
const OWNER_B_MEMBERSHIP = "018f0f0f-0000-7000-8000-00000000d120"
const PROVIDER_DOCTOR = "018f0f0f-0000-7000-8000-00000000d201"

function toCookieHeader(setCookies: readonly string[]): string {
  return setCookies
    .map((cookie) => cookie.split(";", 1)[0] ?? "")
    .filter((pair) => pair.length > 0)
    .join("; ")
}

interface SendOptions {
  readonly method?: string
  readonly cookie?: string | undefined
  readonly origin?: string
  readonly body?: unknown
}

describe("staff administration HTTP routes", () => {
  let testDb: TestDatabase
  let app: ReturnType<typeof createApp>
  const cookies: Partial<Record<Key, string>> = {}
  const userIds: Partial<Record<Key, Id>> = {}

  function send(path: string, options: SendOptions = {}): Promise<Response> {
    const headers = new Headers({ origin: options.origin ?? TRUSTED_ORIGIN })
    if (options.cookie !== undefined) headers.set("cookie", options.cookie)
    if (options.body !== undefined) {
      headers.set("content-type", "application/json")
    }
    return Promise.resolve(
      app.request(path, {
        method: options.method ?? "GET",
        headers,
        ...(options.body === undefined
          ? {}
          : { body: JSON.stringify(options.body) }),
      }),
    )
  }

  async function seed(
    clinicId: string,
    work: (tx: Transaction) => Promise<void>,
  ): Promise<void> {
    await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      await work(tx)
    })
  }

  async function auditFor(entityId: string) {
    let rows: { entity: string; action: string; diffJson: unknown }[] = []
    await seed(CLINIC_A, async (tx) => {
      rows = await tx.orm
        .select({
          entity: auditLog.entity,
          action: auditLog.action,
          diffJson: auditLog.diffJson,
        })
        .from(auditLog)
        .where(eq(auditLog.entityId, entityId))
    })
    return rows
  }

  async function providerFor(userId: string) {
    let rows: { displayName: string; deletedAt: string | null }[] = []
    await seed(CLINIC_A, async (tx) => {
      rows = await tx.orm
        .select({
          displayName: providers.displayName,
          deletedAt: providers.deletedAt,
        })
        .from(providers)
        .where(
          and(eq(providers.clinicId, CLINIC_A), eq(providers.userId, userId)),
        )
    })
    return rows
  }

  async function activeOf(role: (typeof ROLES)[number]): Promise<boolean> {
    let active = false
    await seed(CLINIC_A, async (tx) => {
      const [row] = await tx.orm
        .select({ active: memberships.active })
        .from(memberships)
        .where(eq(memberships.id, membershipOf(role)))
      active = row?.active === true
    })
    return active
  }

  async function providerIdFor(userId: string): Promise<string> {
    let id = ""
    await seed(CLINIC_A, async (tx) => {
      const [row] = await tx.orm
        .select({ id: providers.id })
        .from(providers)
        .where(
          and(eq(providers.clinicId, CLINIC_A), eq(providers.userId, userId)),
        )
      id = row?.id ?? ""
    })
    return id
  }

  async function auditRowsByEntity(entity: string, entityId: string) {
    let rows: { action: string; diffJson: unknown }[] = []
    await seed(CLINIC_A, async (tx) => {
      rows = await tx.orm
        .select({ action: auditLog.action, diffJson: auditLog.diffJson })
        .from(auditLog)
        .where(
          and(eq(auditLog.entity, entity), eq(auditLog.entityId, entityId)),
        )
    })
    return rows
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
    app = createApp({
      logger: () => {},
      mountFeatures: (instance) =>
        registerStaffAdminRoutes(instance, {
          database: testDb.database,
          config: authConfig,
        }),
    })

    const people: { key: Key; name: string }[] = [
      ...ROLES.map((role) => ({ key: role, name: `مستخدم ${role}` })),
      { key: "outsider", name: "خارج العيادة" },
      { key: "ownerB", name: "مالك ب" },
    ]
    const identities = await testDb.database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      const created: { key: Key; id: string; email: string }[] = []
      for (const person of people) {
        const identity = await createIdentity(tx, authConfig, {
          name: person.name,
          email: email(`staff-${person.key}`),
          password: PASSWORD,
        })
        created.push({
          key: person.key,
          id: identity.id,
          email: identity.email,
        })
      }
      const headers = new Headers({ origin: TRUSTED_ORIGIN })
      for (const identity of created) {
        const signed = await signIn(
          tx,
          authConfig,
          { email: identity.email, password: PASSWORD },
          headers,
        )
        cookies[identity.key] = toCookieHeader(signed.cookies)
        userIds[identity.key] = idSchema.parse(identity.id)
      }
      return created
    })
    expect(identities).toHaveLength(people.length)

    for (const [clinicId, name, slug] of [
      [CLINIC_A, "عيادة إدارة أ", "staff-admin-a"],
      [CLINIC_B, "عيادة إدارة ب", "staff-admin-b"],
    ] as const) {
      await seed(clinicId, async (tx) => {
        await tx.orm.insert(clinics).values({ id: clinicId, name, slug })
      })
    }
    await seed(CLINIC_A, async (tx) => {
      await tx.orm.insert(memberships).values(
        ROLES.map((role) => ({
          id: membershipOf(role),
          clinicId: CLINIC_A,
          userId: userIds[role] ?? "",
          role,
        })),
      )
      await tx.orm.insert(providers).values({
        id: PROVIDER_DOCTOR,
        clinicId: CLINIC_A,
        userId: userIds.doctor ?? "",
        displayName: "طبيب تجريبي أ",
      })
    })
    await seed(CLINIC_B, async (tx) => {
      await tx.orm.insert(memberships).values({
        id: OWNER_B_MEMBERSHIP,
        clinicId: CLINIC_B,
        userId: userIds.ownerB ?? "",
        role: "owner",
      })
    })
  })

  afterAll(async () => {
    await testDb.close()
  })

  it("rejects anonymous, outsider, wrong-origin and under-privileged requests", async () => {
    expect((await send(staffA)).status).toBe(401)
    expect((await send(staffA, { cookie: cookies.secretary })).status).toBe(403)
    expect((await send(directoryA, { cookie: cookies.outsider })).status).toBe(
      403,
    )
    expect(
      (
        await send(membershipPath(membershipOf("nurse")), {
          method: "PATCH",
          cookie: cookies.owner,
          origin: "https://evil.example.test",
          body: { action: "deactivate" },
        })
      ).status,
    ).toBe(403)
    expect(
      (
        await send(membershipPath(membershipOf("nurse")), {
          method: "PATCH",
          cookie: cookies.secretary,
          body: { action: "deactivate" },
        })
      ).status,
    ).toBe(403)
  })

  it("lists staff for the owner and names for every member without contacts", async () => {
    const response = await send(staffA, { cookie: cookies.owner })
    expect(response.status).toBe(200)
    const body = (await response.json()) as {
      data: unknown[]
      total: number
    }
    expect(body.total).toBe(ROLES.length)
    const ids = body.data.map(
      (row) => adminStaffDtoSchema.parse(row).membershipId,
    )
    expect(ids).toEqual(ROLES.map((role) => membershipOf(role)).sort())
    expect(JSON.stringify(body)).not.toMatch(/@|email/)

    const directory = await send(directoryA, { cookie: cookies.nurse })
    expect(directory.status).toBe(200)
    const directoryBody = (await directory.json()) as { data: unknown[] }
    const entries = directoryBody.data.map((row) =>
      staffDirectoryEntrySchema.parse(row),
    )
    expect(entries).toHaveLength(ROLES.length)
    const sorted = entries.map((entry) => entry.userId)
    expect(sorted).toEqual([...sorted].sort())
    expect(JSON.stringify(directoryBody)).not.toMatch(
      /@|email|role|membershipId/,
    )
  })

  it("refuses owner changes, cross-clinic targets and invalid bodies", async () => {
    const ownerPath = membershipPath(membershipOf("owner"))
    const patch = (
      body: unknown,
      path = membershipPath(membershipOf("nurse")),
    ) =>
      send(path, {
        method: "PATCH",
        cookie: cookies.owner,
        body,
      })

    expect((await patch({ action: "deactivate" }, ownerPath)).status).toBe(409)
    expect(
      (await patch({ action: "role", role: "secretary" }, ownerPath)).status,
    ).toBe(409)
    expect((await patch({ action: "role", role: "owner" })).status).toBe(409)
    expect((await patch({ action: "role", role: "doctor" })).status).toBe(400)
    expect(
      (
        await patch(
          { action: "deactivate", extra: true },
          membershipPath(membershipOf("nurse")),
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await patch(
          { action: "deactivate" },
          membershipPath(OWNER_B_MEMBERSHIP),
        )
      ).status,
    ).toBe(404)
    expect(await activeOf("owner")).toBe(true)
  })

  it("converts a nurse to a doctor with a provider profile, one audit per change", async () => {
    const nursePath = membershipPath(membershipOf("nurse"))
    const response = await send(nursePath, {
      method: "PATCH",
      cookie: cookies.owner,
      body: {
        action: "role",
        role: "doctor",
        providerName: "  طبيبة تجريبية  ",
      },
    })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: unknown }
    const view = adminStaffDtoSchema.parse(body.data)
    expect(view.role).toBe("doctor")
    expect(view.name).toBe(`مستخدم nurse`)

    const profile = await providerFor(userIds.nurse ?? "")
    expect(profile).toEqual([{ displayName: "طبيبة تجريبية", deletedAt: null }])
    const roleAudit = (await auditFor(membershipOf("nurse"))).filter(
      (row) => row.action === "update",
    )
    expect(roleAudit).toHaveLength(1)

    // The same patch again is a no-op: no write and no extra audit row.
    expect(
      (
        await send(nursePath, {
          method: "PATCH",
          cookie: cookies.owner,
          body: {
            action: "role",
            role: "doctor",
            providerName: "طبيبة تجريبية",
          },
        })
      ).status,
    ).toBe(200)
    expect(
      (await auditFor(membershipOf("nurse"))).filter(
        (row) => row.action === "update",
      ),
    ).toHaveLength(1)

    // Renaming an existing doctor writes one provider audit row.
    expect(
      (
        await send(nursePath, {
          method: "PATCH",
          cookie: cookies.owner,
          body: { action: "role", role: "doctor", providerName: "طبيبة معدلة" },
        })
      ).status,
    ).toBe(200)
    expect(await providerFor(userIds.nurse ?? "")).toEqual([
      { displayName: "طبيبة معدلة", deletedAt: null },
    ])
  })

  it("keeps a provider profile when the doctor changes to another role", async () => {
    const doctorPath = membershipPath(membershipOf("doctor"))
    const response = await send(doctorPath, {
      method: "PATCH",
      cookie: cookies.owner,
      body: { action: "role", role: "accountant" },
    })
    expect(response.status).toBe(200)
    expect(
      adminStaffDtoSchema.parse(
        ((await response.json()) as { data: unknown }).data,
      ).role,
    ).toBe("accountant")
    expect(await providerFor(userIds.doctor ?? "")).toEqual([
      { displayName: "طبيب تجريبي أ", deletedAt: null },
    ])
    const doctorAudit = await auditFor(membershipOf("doctor"))
    expect(doctorAudit.filter((row) => row.action === "update")).toHaveLength(1)
  })

  it("deactivates and reactivates a secretary with immediate effect", async () => {
    const secretaryPath = membershipPath(membershipOf("secretary"))
    const change = (action: "deactivate" | "reactivate") =>
      send(secretaryPath, {
        method: "PATCH",
        cookie: cookies.owner,
        body: { action },
      })

    expect((await change("deactivate")).status).toBe(200)
    expect(await activeOf("secretary")).toBe(false)
    // The next request from the deactivated member is refused at once.
    expect((await send(directoryA, { cookie: cookies.secretary })).status).toBe(
      403,
    )
    // Another clinic's session is untouched by this change.
    expect((await send(directoryB, { cookie: cookies.ownerB })).status).toBe(
      200,
    )

    const repeat = await change("deactivate")
    expect(repeat.status).toBe(200)
    expect(
      (await auditFor(membershipOf("secretary"))).filter(
        (row) => row.action === "status_change",
      ),
    ).toHaveLength(1)

    expect((await change("reactivate")).status).toBe(200)
    expect(await activeOf("secretary")).toBe(true)
    // Reactivation keeps the stored role, so the member sees the directory again.
    expect((await send(directoryA, { cookie: cookies.secretary })).status).toBe(
      200,
    )
    const listed = (await (
      await send(staffA, { cookie: cookies.owner })
    ).json()) as { data: unknown[] }
    const secretary = listed.data
      .map((row) => adminStaffDtoSchema.parse(row))
      .find((row) => row.membershipId === membershipOf("secretary"))
    expect(secretary).toMatchObject({ role: "secretary", active: true })
    expect(
      (await auditFor(membershipOf("secretary"))).filter(
        (row) => row.action === "status_change",
      ),
    ).toHaveLength(2)
  })

  it("audits every provider profile write with the role change in the same transaction", async () => {
    const secretaryId = membershipOf("secretary")
    const path = membershipPath(secretaryId)
    const providerAudit = async (): Promise<
      { action: string; diffJson: unknown }[]
    > => {
      const profile = await providerIdFor(userIds.secretary ?? "")
      return (await auditRowsByEntity("provider", profile)).map((row) => ({
        action: row.action,
        diffJson: row.diffJson,
      }))
    }
    const patch = (body: unknown) =>
      send(path, { method: "PATCH", cookie: cookies.owner, body })

    expect(
      (
        await patch({
          action: "role",
          role: "doctor",
          providerName: "طبيب مؤقت",
        })
      ).status,
    ).toBe(200)
    expect(await providerAudit()).toEqual([
      { action: "create", diffJson: { fields: ["displayName"] } },
    ])

    // An unchanged request writes neither a membership nor a provider row.
    expect(
      (
        await patch({
          action: "role",
          role: "doctor",
          providerName: "طبيب مؤقت",
        })
      ).status,
    ).toBe(200)
    expect(await providerAudit()).toHaveLength(1)

    // A rename writes one update row; the role change writes its membership row.
    expect(
      (
        await patch({
          action: "role",
          role: "doctor",
          providerName: "طبيب معدل",
        })
      ).status,
    ).toBe(200)
    expect((await patch({ action: "role", role: "secretary" })).status).toBe(
      200,
    )
    expect((await providerAudit()).map((row) => row.action).sort()).toEqual([
      "create",
      "update",
    ])
    expect(await providerFor(userIds.secretary ?? "")).toEqual([
      { displayName: "طبيب معدل", deletedAt: null },
    ])
  })
})
