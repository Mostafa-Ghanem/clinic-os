import { outboundMessages } from "@clinic-os/db/schema/outbound-messages"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, expect, it } from "vitest"
import { deliverOtp } from "./otp.ts"
import { withPublished } from "./scope.ts"

const now = "2026-02-01T00:00:00.000Z"
const phone = "+201012345678"
const id = (n: number) =>
  `018f0f0f-0000-7000-8000-${String(n).padStart(12, "0")}`
let db: TestDatabase
beforeAll(async () => {
  db = await createTestDatabase()
  await db.admin.query(
    "INSERT INTO public.clinics (id,name,slug,published) VALUES ($1,'Synthetic','otp-delivery',true)",
    [id(1)],
  )
})
afterAll(async () => db?.close())

it("sends after commit and stores only delivery metadata", async () => {
  let committed = false
  const sent: string[] = []
  const result = await deliverOtp(
    db.database,
    "otp-delivery",
    phone,
    now,
    {
      secret: Buffer.alloc(32, 9),
      newId: () => id(2),
      newCode: () => "123456",
    },
    {
      send: async ({ code }) => {
        sent.push(code)
        committed =
          (await withPublished(
            db.database,
            "otp-delivery",
            async (scope) =>
              (
                await scope.orm.select().from(outboundMessages)
              ).length,
          )) === 1
        return { providerMessageId: "provider-text-1" }
      },
    },
    () => id(3),
  )
  expect(result.challengeHandle).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(result).not.toHaveProperty("generation")
  expect(sent).toEqual(["123456"])
  expect(committed).toBe(true)
  const rows = await withPublished(db.database, "otp-delivery", (scope) =>
    scope.orm.select().from(outboundMessages),
  )
  expect(rows[0]?.status).toBe("sent")
  expect(rows[0]?.providerMsgId).toBe("provider-text-1")
  expect(rows[0]?.replyText).toBeNull()
  expect(rows[0]?.idempotencyKey).not.toContain("123456")
})

it("does not send a duplicate during cooldown", async () => {
  let sends = 0
  await deliverOtp(
    db.database,
    "otp-delivery",
    phone,
    now,
    {
      secret: Buffer.alloc(32, 9),
      newId: () => id(4),
      newCode: () => "654321",
    },
    {
      send: async () => {
        sends++
        return { providerMessageId: `suppressed-${sends}` }
      },
    },
    () => id(5),
  )
  expect(sends).toBe(0)
})

it("records a failed transport without disclosing the code", async () => {
  const later = "2026-02-01T00:02:00.000Z"
  const result = await deliverOtp(
    db.database,
    "otp-delivery",
    phone,
    later,
    {
      secret: Buffer.alloc(32, 9),
      newId: () => id(6),
      newCode: () => "654321",
    },
    {
      send: async () => {
        throw new Error("synthetic transport detail")
      },
    },
    () => id(7),
  )
  expect(result.challengeHandle).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(result.expiresAt).toBe("2026-02-01T00:07:00.000Z")
  expect(result).not.toHaveProperty("generation")
  const rows = await withPublished(db.database, "otp-delivery", (scope) =>
    scope.orm.select().from(outboundMessages),
  )
  expect(rows.find((row) => row.id === id(7))).toMatchObject({
    status: "failed",
    failureCode: "sms_failed",
    providerMsgId: null,
  })
})
