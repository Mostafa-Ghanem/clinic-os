import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { issueChallenge, verifyAndConsume } from "./challenge-service.ts"
import { withPublished } from "./scope.ts"

const clinicA = "018f0f0f-0000-7000-8000-000000000001"
const clinicB = "018f0f0f-0000-7000-8000-000000000002"
const phone = "+201012345678"
const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
const at = (minute: number) =>
  new Date(
    Date.parse("2026-02-01T00:00:00.000Z") + minute * 60_000,
  ).toISOString()
const secret = Buffer.alloc(32, 9)

describe("singleton phone challenges", () => {
  let db: TestDatabase
  let nextId = 100
  const issuer = { secret, newId: () => id(nextId++), newCode: () => "123456" }
  const issue = (slug: string, minute: number) =>
    withPublished(db.database, slug, (scope) =>
      issueChallenge(scope, phone, at(minute), issuer),
    )
  const verify = (
    slug: string,
    minute: number,
    generation: number,
    code: string,
  ) =>
    withPublished(db.database, slug, (scope) =>
      verifyAndConsume(
        scope,
        { phoneE164: phone, generation, code },
        at(minute),
        secret,
      ),
    )

  beforeAll(async () => {
    db = await createTestDatabase()
    await db.admin.query(
      "INSERT INTO public.clinics (id, name, slug, published) VALUES ($1, 'Synthetic A', 'otp-clinic-a', true), ($2, 'Synthetic B', 'otp-clinic-b', true)",
      [clinicA, clinicB],
    )
  })
  afterAll(async () => {
    await db?.close()
  })

  it("enforces cooldown, generation, wrong-attempt lock, expiry and recovery", async () => {
    expect(await issue("otp-clinic-a", 0)).toMatchObject({
      generation: 1,
      expiresAt: at(5),
    })
    expect(await issue("otp-clinic-a", 0)).toBeUndefined()
    expect(await verify("otp-clinic-a", 1, 2, "123456")).toEqual({ ok: false })
    for (let minute = 1; minute <= 4; minute++) {
      expect(await verify("otp-clinic-a", minute, 1, "000000")).toEqual({
        ok: false,
      })
    }
    expect(await issue("otp-clinic-a", 5)).toMatchObject({
      generation: 2,
      expiresAt: at(10),
    })
    expect(await verify("otp-clinic-a", 6, 1, "123456")).toEqual({ ok: false })
    expect(await verify("otp-clinic-a", 6, 2, "000000")).toEqual({ ok: false })
    expect(await verify("otp-clinic-a", 6, 2, "123456")).toEqual({ ok: false })
    expect(await issue("otp-clinic-a", 65)).toBeUndefined()
    expect(await issue("otp-clinic-a", 66)).toMatchObject({
      generation: 3,
      expiresAt: at(71),
    })
    expect(await verify("otp-clinic-a", 71, 3, "123456")).toEqual({ ok: false })
    expect(await issue("otp-clinic-a", 72)).toMatchObject({
      generation: 4,
      expiresAt: at(77),
    })
    expect(await verify("otp-clinic-a", 73, 4, "123456")).toEqual({ ok: true })
    expect(await verify("otp-clinic-a", 73, 4, "123456")).toEqual({ ok: false })
  })

  it("rejects cross-clinic replay and rolls back consumption with failed booking", async () => {
    await withPublished(db.database, "otp-clinic-b", (scope) =>
      issueChallenge(scope, phone, at(0), {
        ...issuer,
        newCode: () => "654321",
      }),
    )
    expect(await verify("otp-clinic-b", 1, 1, "123456")).toEqual({ ok: false })
    expect(await verify("otp-clinic-b", 1, 1, "654321")).toEqual({ ok: true })
    await withPublished(db.database, "otp-clinic-a", (scope) =>
      issueChallenge(scope, "+201112345678", at(80), issuer),
    )
    await expect(
      withPublished(db.database, "otp-clinic-a", async (scope) => {
        expect(
          await verifyAndConsume(
            scope,
            { phoneE164: "+201112345678", generation: 1, code: "123456" },
            at(81),
            secret,
          ),
        ).toEqual({ ok: true })
        throw new Error("synthetic booking conflict")
      }),
    ).rejects.toThrow("synthetic booking conflict")
    const recovered = await withPublished(
      db.database,
      "otp-clinic-a",
      (scope) =>
        verifyAndConsume(
          scope,
          { phoneE164: "+201112345678", generation: 1, code: "123456" },
          at(82),
          secret,
        ),
    )
    expect(recovered).toEqual({ ok: true })
  })
})
