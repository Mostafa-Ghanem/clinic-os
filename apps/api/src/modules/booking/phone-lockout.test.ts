import { afterEach, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  type SecurityWorld,
  slotAt,
} from "../../../test/security-world.ts"

const VICTIM = "+201012345678"
const VICTIM_IP = "203.0.113.9"
const ATTACKER_IP = "198.51.100.7"
const MADE_UP_HANDLE = "A".repeat(43)

describe("a stranger cannot lock a phone out of online booking", () => {
  let world: SecurityWorld
  afterEach(async () => world?.close())

  it("keeps the victim's code usable after bookings with a made-up handle", async () => {
    world = await createSecurityWorld()
    const challenge = await world.requestCode(VICTIM, VICTIM_IP)
    const code = world.sms.at(-1)?.code ?? ""

    const statuses: number[] = []
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const response = await world.submitBooking(
        VICTIM,
        { handle: MADE_UP_HANDLE, code: "000000" },
        slotAt(0),
        ATTACKER_IP,
      )
      statuses.push(response.status)
    }
    // The attacker's own client and phone pair is still limited.
    expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400])
    expect(new Set(statuses.slice(5))).toEqual(new Set([429]))

    const booked = await world.submitBooking(
      VICTIM,
      { handle: String(challenge.data.challengeHandle), code },
      slotAt(0),
      VICTIM_IP,
    )
    expect(booked.status).toBe(201)
  })

  it("does not spend a phone's quota on clinics that do not exist", async () => {
    world = await createSecurityWorld()
    for (let index = 0; index < 6; index += 1) {
      const response = await world.requestCode(
        VICTIM,
        ATTACKER_IP,
        `no-such-clinic-${index}`,
      )
      expect(response.status).toBe(404)
    }
    expect(world.sms).toHaveLength(0)
    expect((await world.requestCode(VICTIM, VICTIM_IP)).status).toBe(200)
    expect(world.sms).toHaveLength(1)
  })

  it("still limits one client that probes clinic names", async () => {
    world = await createSecurityWorld()
    const statuses: number[] = []
    for (let index = 0; index < 11; index += 1) {
      statuses.push(
        (await world.requestCode(VICTIM, ATTACKER_IP, `probe-${index}`)).status,
      )
    }
    expect(statuses.at(9)).toBe(404)
    expect(statuses.at(10)).toBe(429)
  })
})
