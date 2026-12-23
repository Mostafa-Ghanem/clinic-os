import { randomBytes } from "node:crypto"
import { expect, it } from "vitest"
import { digestManageToken } from "./tokens.ts"

it("creates a 32-byte opaque credential and a distinct digest", () => {
  const token = randomBytes(32).toString("base64url")
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)
  expect(digestManageToken(token)).toHaveLength(32)
  expect(digestManageToken(token).toString("hex")).not.toBe(token)
})

it("does not equate invented or modified credentials", () => {
  const token = randomBytes(32).toString("base64url")
  expect(
    digestManageToken(token).equals(
      digestManageToken(randomBytes(32).toString("base64url")),
    ),
  ).toBe(false)
  expect(digestManageToken(token).equals(digestManageToken(`${token}x`))).toBe(
    false,
  )
})
