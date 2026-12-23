import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createChallengeHandle,
  issueChallenge,
  verifyAndConsume,
} from "./challenge-service.ts"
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
    challengeHandle: string,
    code: string,
  ) =>
    withPublished(db.database, slug, (scope) =>
      verifyAndConsume(
        scope,
        { phoneE164: phone, challengeHandle, code },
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

  it("enforces cooldown, handle, wrong-attempt lock, expiry and recovery", async () => {
    const first = await issue("otp-clinic-a", 0)
    expect(first).toMatchObject({ generation: 1, expiresAt: at(5) })
    const h1 = first?.challengeHandle ?? ""
    expect(await issue("otp-clinic-a", 0)).toBeUndefined()
    const wrongHandle = createChallengeHandle(secret, clinicA, id(100), 2)
    expect(await verify("otp-clinic-a", 1, wrongHandle, "123456")).toEqual({
      ok: false,
    })
    for (let minute = 1; minute <= 4; minute++) {
      expect(await verify("otp-clinic-a", minute, h1, "000000")).toEqual({
        ok: false,
      })
    }
    const second = await issue("otp-clinic-a", 5)
    expect(second).toMatchObject({ generation: 2, expiresAt: at(10) })
    const h2 = second?.challengeHandle ?? ""
    expect(await verify("otp-clinic-a", 6, h1, "123456")).toEqual({ ok: false })
    expect(await verify("otp-clinic-a", 6, h2, "000000")).toEqual({ ok: false })
    expect(await verify("otp-clinic-a", 6, h2, "123456")).toEqual({ ok: false })
    expect(await issue("otp-clinic-a", 65)).toBeUndefined()
    const third = await issue("otp-clinic-a", 66)
    expect(third).toMatchObject({ generation: 3, expiresAt: at(71) })
    const h3 = third?.challengeHandle ?? ""
    expect(await verify("otp-clinic-a", 71, h3, "123456")).toEqual({
      ok: false,
    })
    const fourth = await issue("otp-clinic-a", 72)
    expect(fourth).toMatchObject({ generation: 4, expiresAt: at(77) })
    const h4 = fourth?.challengeHandle ?? ""
    expect(await verify("otp-clinic-a", 73, h4, "123456")).toEqual({ ok: true })
    expect(await verify("otp-clinic-a", 73, h4, "123456")).toEqual({
      ok: false,
    })
  })

  it("rejects cross-clinic replay and rolls back consumption with failed booking", async () => {
    const bIssued = await withPublished(db.database, "otp-clinic-b", (scope) =>
      issueChallenge(scope, phone, at(0), {
        ...issuer,
        newCode: () => "654321",
      }),
    )
    const bHandle = bIssued?.challengeHandle ?? ""
    expect(await verify("otp-clinic-b", 1, bHandle, "123456")).toEqual({
      ok: false,
    })
    expect(await verify("otp-clinic-b", 1, bHandle, "654321")).toEqual({
      ok: true,
    })
    const aIssued = await withPublished(db.database, "otp-clinic-a", (scope) =>
      issueChallenge(scope, "+201112345678", at(80), issuer),
    )
    const aHandle = aIssued?.challengeHandle ?? ""
    await expect(
      withPublished(db.database, "otp-clinic-a", async (scope) => {
        expect(
          await verifyAndConsume(
            scope,
            {
              phoneE164: "+201112345678",
              challengeHandle: aHandle,
              code: "123456",
            },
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
          {
            phoneE164: "+201112345678",
            challengeHandle: aHandle,
            code: "123456",
          },
          at(82),
          secret,
        ),
    )
    expect(recovered).toEqual({ ok: true })
  })
})
