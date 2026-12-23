import { afterAll, beforeAll, describe, expect, it } from "vitest"
import {
  createSecurityWorld,
  ORIGIN,
  type SecurityWorld,
} from "../../../test/security-world.ts"
import { resolveClientAddress } from "./sign-in-limit.ts"

describe("IPv6 clients are limited by network, not by address", () => {
  let world: SecurityWorld
  beforeAll(async () => {
    world = await createSecurityWorld()
  })
  afterAll(async () => world?.close())

  const attempt = async (ip: string) =>
    (
      await world.call("POST", "/v1/auth/sign-in", {
        ip,
        headers: { origin: ORIGIN },
        body: { email: "owner@example.test", password: "Wrong-password-123" },
      })
    ).status

  it("stops one /64 after the same number of guesses as one IPv4 address", async () => {
    const statuses: number[] = []
    for (let host = 1; host <= 7; host += 1) {
      statuses.push(await attempt(`2001:db8:2:2:${host}::${host}`))
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429])
    expect(await attempt("2001:db8:2:3::1")).toBe(401)
  })

  it("groups only client addresses, never the trusted relay itself", () => {
    const resolve = (peer: string, client: string) =>
      resolveClientAddress(
        peer,
        new Headers({ "x-real-ip": client }),
        new Set(["2001:db8:9:9::1"]),
      )
    expect(resolve("2001:db8:9:9::1", "2001:DB8::a:b:c:d")).toBe(
      "2001:db8:0:0::/64",
    )
    expect(resolve("2001:db8:9:9::1", "::1")).toBe("0:0:0:0::/64")
    expect(resolve("2001:db8:9:9::1", "::ffff:198.51.100.8")).toBe(
      "198.51.100.8",
    )
    expect(() => resolve("2001:db8:9:9::2", "198.51.100.8")).toThrow(
      "FORBIDDEN",
    )
    expect(
      resolveClientAddress("2001:db8:1:2:3:4:5:6", new Headers(), undefined),
    ).toBe("2001:db8:1:2::/64")
  })
})
