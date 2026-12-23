import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { readRuntimeConfig } from "./runtime-config.ts"

const secret = "synthetic-runtime-secret-with-at-least-32-characters"
const postgresUrl = "postgresql://clinic_runtime@127.0.0.1:5432/clinic_os"

describe("readRuntimeConfig", () => {
  it("uses safe local defaults and disables registration without a token", () => {
    const config = readRuntimeConfig({ CLINIC_AUTH_SECRET: secret })

    expect(config).toMatchObject({
      port: 3000,
      trustedOrigin: "http://127.0.0.1:5173",
      database: { mode: "pglite" },
    })
    expect(config.bootstrapToken).toBeUndefined()
  })

  it("accepts a valid port, origin, secret, and optional bootstrap token", () => {
    const config = readRuntimeConfig({
      NODE_ENV: "test",
      PORT: "4321",
      CLINIC_ORIGIN: "https://clinic.example.test",
      CLINIC_LOCAL_HTTPS_TEST: "true",
      CLINIC_AUTH_SECRET: secret,
      CLINIC_BOOTSTRAP_TOKEN: "synthetic-bootstrap-token-with-32-chars",
    })

    expect(config.port).toBe(4321)
    expect(config.trustedOrigin).toBe("https://clinic.example.test")
    expect(config.bootstrapToken).toBe(
      "synthetic-bootstrap-token-with-32-chars",
    )
  })

  it("rejects duplicate secrets without echoing their values", () => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: secret,
        CLINIC_BOOTSTRAP_TOKEN: secret,
      }),
    ).toThrow("CLINIC_BOOTSTRAP_TOKEN must differ from CLINIC_AUTH_SECRET")
  })

  it("rejects unknown NODE_ENV and HTTPS origin when NODE_ENV is unset", () => {
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "staging",
        CLINIC_AUTH_SECRET: secret,
      }),
    ).toThrow("NODE_ENV")
    expect(() =>
      readRuntimeConfig({
        CLINIC_ORIGIN: "https://clinic.example.test",
        CLINIC_AUTH_SECRET: secret,
      }),
    ).toThrow("HTTPS CLINIC_ORIGIN requires NODE_ENV=production")
  })

  it.each([undefined, "development", "test"])(
    "refuses a public HTTPS origin when NODE_ENV is %s, even with the local test exception",
    (nodeEnv) => {
      const read = (origin: string, localTest?: string) =>
        readRuntimeConfig({
          ...(nodeEnv === undefined ? {} : { NODE_ENV: nodeEnv }),
          ...(localTest === undefined
            ? {}
            : { CLINIC_LOCAL_HTTPS_TEST: localTest }),
          CLINIC_ORIGIN: origin,
          CLINIC_AUTH_SECRET: secret,
        })
      const refusal = "HTTPS CLINIC_ORIGIN requires NODE_ENV=production"
      expect(() => read("https://clinic.example.com")).toThrow(refusal)
      expect(() => read("https://clinic.example.com", "true")).toThrow(refusal)
      expect(() => read("https://localhost.example.com", "true")).toThrow(
        refusal,
      )
      expect(() => read("https://localhost:5173")).toThrow(refusal)
      if (nodeEnv === undefined) {
        expect(() => read("https://localhost:5173", "true")).toThrow(refusal)
      } else {
        expect(read("https://localhost:5173", "true").nodeEnv).toBe(nodeEnv)
      }
    },
  )

  it("refuses the local HTTPS test exception in production", () => {
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_LOCAL_HTTPS_TEST: "true",
        CLINIC_AUTH_SECRET: secret,
        CLINIC_DATABASE_URL: postgresUrl,
        CLINIC_ORIGIN: "https://clinic.example.test",
      }),
    ).toThrow("Production refuses CLINIC_LOCAL_HTTPS_TEST")
  })

  it("refuses CLINIC_SYNTHETIC_MODE with an HTTPS origin", () => {
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "test",
        CLINIC_ORIGIN: "https://clinic.example.test",
        CLINIC_LOCAL_HTTPS_TEST: "true",
        CLINIC_AUTH_SECRET: secret,
        CLINIC_BOOKING_ENABLED: "true",
        CLINIC_SYNTHETIC_MODE: "true",
        CLINIC_BOOKING_SECRET: "synthetic-booking-secret-with-32-chars!",
        CLINIC_BOOKING_OTP_SECRET: "synthetic-otp-secret-with-32-chars-ok!",
      }),
    ).toThrow("HTTPS origin refuses CLINIC_SYNTHETIC_MODE")
  })

  it.each([
    ["missing", undefined],
    ["short", "short-secret"],
  ])("rejects a %s auth secret without echoing its value", (_name, value) => {
    expect(() =>
      readRuntimeConfig({
        ...(value === undefined ? {} : { CLINIC_AUTH_SECRET: value }),
      }),
    ).toThrow("CLINIC_AUTH_SECRET")
  })

  it("rejects a short bootstrap token without echoing its value", () => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: secret,
        CLINIC_BOOTSTRAP_TOKEN: "short-bootstrap",
      }),
    ).toThrow("CLINIC_BOOTSTRAP_TOKEN")
  })

  it.each(["0", "65536"])("rejects port %s", (port) => {
    expect(() =>
      readRuntimeConfig({ CLINIC_AUTH_SECRET: secret, PORT: port }),
    ).toThrow("PORT")
  })

  it.each([
    "https://clinic.example.test/clinic",
    "https://user@clinic.example.test",
    "https://clinic.example.test?",
    "https://clinic.example.test#",
  ])("rejects a non-origin CLINIC_ORIGIN", (origin) => {
    expect(() =>
      readRuntimeConfig({ CLINIC_AUTH_SECRET: secret, CLINIC_ORIGIN: origin }),
    ).toThrow("CLINIC_ORIGIN")
  })

  it("requires PostgreSQL and HTTPS in production", () => {
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_DB_MODE: "pglite",
        CLINIC_AUTH_SECRET: secret,
        CLINIC_ORIGIN: "https://clinic.example.test",
      }),
    ).toThrow("Production requires PostgreSQL mode")
    expect(() =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_AUTH_SECRET: secret,
        CLINIC_DATABASE_URL: postgresUrl,
        CLINIC_ORIGIN: "http://clinic.example.test",
      }),
    ).toThrow("HTTPS")
  })

  it("accepts explicit PostgreSQL production configuration", () => {
    const config = readRuntimeConfig({
      NODE_ENV: "production",
      CLINIC_AUTH_SECRET: secret,
      CLINIC_DATABASE_URL: postgresUrl,
      CLINIC_ORIGIN: "https://clinic.example.test",
    })

    expect(config.database).toEqual({ mode: "postgres", url: postgresUrl })
  })

  it("requires a database URL in PostgreSQL mode", () => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: secret,
        CLINIC_DB_MODE: "postgres",
      }),
    ).toThrow("CLINIC_DATABASE_URL")
  })

  it("reads an absolute attachment root and leaves it unset otherwise", () => {
    const root = resolve("synthetic-attachments-root")
    expect(
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: secret,
        CLINIC_ATTACHMENT_ROOT: root,
      }).attachmentRoot,
    ).toBe(root)
    expect(
      readRuntimeConfig({ CLINIC_AUTH_SECRET: secret }).attachmentRoot,
    ).toBeUndefined()
  })

  it("rejects a relative attachment root", () => {
    expect(() =>
      readRuntimeConfig({
        CLINIC_AUTH_SECRET: secret,
        CLINIC_ATTACHMENT_ROOT: "relative/attachments",
      }),
    ).toThrow("CLINIC_ATTACHMENT_ROOT must be an absolute path")
  })

  describe("production credentials", () => {
    const production = (extra: Record<string, string>) =>
      readRuntimeConfig({
        NODE_ENV: "production",
        CLINIC_ORIGIN: "https://clinic.example.test",
        CLINIC_AUTH_SECRET: secret,
        CLINIC_DATABASE_URL: postgresUrl,
        ...extra,
      })
    const remote = "postgresql://clinic_runtime@db.example.test:5432/clinic_os"

    it.each([
      ["one repeated character", "a".repeat(32)],
      ["a repeated word", "changeme-".repeat(5)],
      ["a few characters", "0101100110100110010110011010010110"],
    ])("refuses a secret made of %s", (_name, value) => {
      for (const name of ["CLINIC_AUTH_SECRET", "CLINIC_BOOTSTRAP_TOKEN"]) {
        let message = ""
        try {
          production({ [name]: value })
        } catch (error) {
          message = String(error)
        }
        expect(message).toContain(`${name} is too predictable`)
        expect(message).not.toContain(value)
      }
    })

    it("accepts random hex and base64 secrets", () => {
      for (const value of [
        "9f2c61d07ab34e58c1f06d9b24a7e385",
        "q0Zr7m3Hc1VtXy9LwKp2Nd8sGf5JbEaU6iRoTzQhWkM=",
      ])
        expect(production({ CLINIC_AUTH_SECRET: value }).authSecret).toBe(value)
    })

    it.each([
      remote,
      `${remote}?sslmode=disable`,
      `${remote}?sslmode=no-verify`,
      `${remote}?sslmode=require`,
      `${remote}?sslmode=verify-full&sslmode=disable`,
      `${postgresUrl}?host=db.example.test`,
      `${remote}?sslmode=verify-full&host=other.example.test`,
      "postgresql://clinic_runtime@localhost.example.test/clinic_os",
    ])("refuses the unverified remote database %s", (url) => {
      expect(() => production({ CLINIC_DATABASE_URL: url })).toThrow(
        "CLINIC_DATABASE_URL",
      )
    })

    it("accepts verified remote and loopback databases", () => {
      for (const url of [
        `${remote}?sslmode=verify-full`,
        `${remote}?sslmode=verify-full&sslrootcert=/etc/clinic/ca.pem`,
        postgresUrl,
        "postgresql://clinic_runtime@[::1]:5432/clinic_os",
      ])
        expect(production({ CLINIC_DATABASE_URL: url }).database).toEqual({
          mode: "postgres",
          url,
        })
    })

    it.each([
      remote,
      `${remote}?sslmode=disable`,
      `${remote}?sslmode=require`,
      `${remote}?sslmode=verify-full&sslmode=disable`,
      `${remote}?sslmode=verify-full&host=other.example.test`,
      "postgresql://clinic_queue@127.0.0.1/clinic_queue?host=db.example.test",
    ])("refuses the unverified remote queue database %s", (url) => {
      expect(() => production({ CLINIC_QUEUE_DATABASE_URL: url })).toThrow(
        /^CLINIC_QUEUE_DATABASE_URL (needs sslmode=verify-full|must not set host)/,
      )
    })

    it("accepts verified remote and loopback queue databases", () => {
      for (const url of [
        `${remote}?sslmode=verify-full`,
        "postgresql://clinic_queue@127.0.0.1:5432/clinic_queue",
      ])
        expect(() =>
          production({ CLINIC_QUEUE_DATABASE_URL: url }),
        ).not.toThrow()
    })
  })
})
