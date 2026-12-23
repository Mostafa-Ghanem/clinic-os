import { describe, expect, it } from "vitest"
import type { z } from "zod"
import {
  dateSchema,
  ERROR_CODES,
  ERROR_MESSAGE_KEYS,
  errorEnvelopeSchema,
  findErrorMessageKeyIssues,
  idSchema,
  instantSchema,
  mobileSchema,
  moneySchema,
  pageQuerySchema,
  requestIdSchema,
} from "./base.ts"

interface SchemaCase {
  readonly name: string
  readonly schema: z.ZodType
  readonly input: unknown
  readonly ok: boolean
  readonly output?: unknown
}

const validEnvelope = {
  error: {
    code: "VALIDATION_ERROR",
    messageKey: "errors.validation",
    requestId: "c8081953-2181-4436-8fc6-3c3c50ad50ab",
  },
}

const cases: readonly SchemaCase[] = [
  {
    name: "01 id: canonical lowercase UUIDv7 with RFC variant",
    schema: idSchema,
    input: "018f0f0f-0000-7000-8000-000000000001",
    ok: true,
  },
  {
    name: "02 id: uppercase wire form",
    schema: idSchema,
    input: "018F0F0F-0000-7000-8000-000000000001",
    ok: false,
  },
  {
    name: "03 id: UUIDv4 version",
    schema: idSchema,
    input: "018f0f0f-0000-4000-8000-000000000001",
    ok: false,
  },
  {
    name: "04 id: invalid variant nibble",
    schema: idSchema,
    input: "018f0f0f-0000-7000-7000-000000000001",
    ok: false,
  },
  {
    name: "05 id: nil UUID",
    schema: idSchema,
    input: "00000000-0000-0000-0000-000000000000",
    ok: false,
  },
  {
    name: "06 requestId: canonical lowercase UUIDv4",
    schema: requestIdSchema,
    input: "c8081953-2181-4436-8fc6-3c3c50ad50ab",
    ok: true,
  },
  {
    name: "07 money: zero",
    schema: moneySchema,
    input: 0,
    ok: true,
  },
  {
    name: "08 money: 125050 piastres",
    schema: moneySchema,
    input: 125050,
    ok: true,
  },
  {
    name: "09 money: maximum 2147483647",
    schema: moneySchema,
    input: 2147483647,
    ok: true,
  },
  {
    name: "10 money: negative",
    schema: moneySchema,
    input: -1,
    ok: false,
  },
  {
    name: "11 money: fractional piastres",
    schema: moneySchema,
    input: 12.5,
    ok: false,
  },
  {
    name: "12 money: above maximum",
    schema: moneySchema,
    input: 2147483648,
    ok: false,
  },
  {
    name: "13 mobile: +20 10 prefix",
    schema: mobileSchema,
    input: "+201000000000",
    ok: true,
  },
  {
    name: "14 mobile: +20 11 prefix",
    schema: mobileSchema,
    input: "+201100000000",
    ok: true,
  },
  {
    name: "15 mobile: +20 15 prefix",
    schema: mobileSchema,
    input: "+201500000000",
    ok: true,
  },
  {
    name: "16 mobile: national trunk form without country code",
    schema: mobileSchema,
    input: "01000000000",
    ok: false,
  },
  {
    name: "17 mobile: unsupported 13 prefix",
    schema: mobileSchema,
    input: "+201300000000",
    ok: false,
  },
  {
    name: "18 mobile: one digit too long",
    schema: mobileSchema,
    input: "+2010000000000",
    ok: false,
  },
  {
    name: "19 date: leap day in a leap year",
    schema: dateSchema,
    input: "2024-02-29",
    ok: true,
  },
  {
    name: "20 date: ordinary calendar date",
    schema: dateSchema,
    input: "2026-12-23",
    ok: true,
  },
  {
    name: "21 date: leap day in a common year",
    schema: dateSchema,
    input: "2026-02-29",
    ok: false,
  },
  {
    name: "22 date: day 31 in April",
    schema: dateSchema,
    input: "2026-04-31",
    ok: false,
  },
  {
    name: "23 date: unpadded month",
    schema: dateSchema,
    input: "2026-1-01",
    ok: false,
  },
  {
    name: "24 date: year zero",
    schema: dateSchema,
    input: "0000-01-01",
    ok: false,
  },
  {
    name: "25 instant: three fractional digits with Z",
    schema: instantSchema,
    input: "2026-12-23T10:00:00.123Z",
    ok: true,
  },
  {
    name: "26 instant: leap day with zero milliseconds",
    schema: instantSchema,
    input: "2024-02-29T00:00:00.000Z",
    ok: true,
  },
  {
    name: "27 instant: missing fractional seconds",
    schema: instantSchema,
    input: "2026-12-23T10:00:00Z",
    ok: false,
  },
  {
    name: "28 instant: numeric offset instead of Z",
    schema: instantSchema,
    input: "2026-12-23T12:00:00.123+02:00",
    ok: false,
  },
  {
    name: "29 instant: impossible leap day",
    schema: instantSchema,
    input: "2026-02-29T00:00:00.000Z",
    ok: false,
  },
  {
    name: "30 instant: hour 24",
    schema: instantSchema,
    input: "2026-12-23T24:00:00.000Z",
    ok: false,
  },
  {
    name: "31 pageQuery: defaults for an empty query",
    schema: pageQuerySchema,
    input: {},
    ok: true,
    output: { page: 1, pageSize: 20 },
  },
  {
    name: "32 pageQuery: digit strings convert after validation",
    schema: pageQuerySchema,
    input: { page: "2", pageSize: "100" },
    ok: true,
    output: { page: 2, pageSize: 100 },
  },
  {
    name: "33 pageQuery: page zero is below range",
    schema: pageQuerySchema,
    input: { page: "0" },
    ok: false,
  },
  {
    name: "34 pageQuery: pageSize above range",
    schema: pageQuerySchema,
    input: { pageSize: "101" },
    ok: false,
  },
  {
    name: "35 pageQuery: leading zero",
    schema: pageQuerySchema,
    input: { page: "01" },
    ok: false,
  },
  {
    name: "36 error: canonical envelope",
    schema: errorEnvelopeSchema,
    input: validEnvelope,
    ok: true,
  },
  {
    name: "37 error: envelope with one detail",
    schema: errorEnvelopeSchema,
    input: {
      error: {
        ...validEnvelope.error,
        details: [{ path: "body.name", code: "invalid_type" }],
      },
    },
    ok: true,
  },
  {
    name: "38 error: messageKey does not match code",
    schema: errorEnvelopeSchema,
    input: {
      error: { ...validEnvelope.error, messageKey: "errors.internal" },
    },
    ok: false,
  },
  {
    name: "39 error: requestId omitted",
    schema: errorEnvelopeSchema,
    input: {
      error: {
        code: "VALIDATION_ERROR",
        messageKey: "errors.validation",
      },
    },
    ok: false,
  },
  {
    name: "40 error: extra stack field",
    schema: errorEnvelopeSchema,
    input: {
      error: { ...validEnvelope.error, stack: "trace" },
    },
    ok: false,
  },
]

describe("@clinic-os/shared base schemas", () => {
  it("has exactly 40 table cases", () => {
    expect(cases).toHaveLength(40)
  })

  it.each(cases)("$name", ({ schema, input, ok, output }) => {
    const result = schema.safeParse(input)

    expect(result.success).toBe(ok)
    if (ok) {
      expect(result.data).toEqual(output !== undefined ? output : input)
    }
  })
})

describe("error message key constant", () => {
  it("is consistent for every error code", () => {
    expect(findErrorMessageKeyIssues(ERROR_MESSAGE_KEYS, ERROR_CODES)).toEqual(
      [],
    )
  })

  it("reports malformed, duplicate and unexpected entries", () => {
    const broken = {
      VALIDATION_ERROR: "errors.validation",
      UNAUTHENTICATED: "validation",
      FORBIDDEN: "errors.validation",
      EXTRA_CODE: "errors.extra",
    }

    expect(
      findErrorMessageKeyIssues(broken, [
        "VALIDATION_ERROR",
        "UNAUTHENTICATED",
        "FORBIDDEN",
      ]),
    ).toEqual([
      "UNAUTHENTICATED: malformed messageKey",
      "FORBIDDEN: duplicate messageKey",
      "EXTRA_CODE: unexpected code",
    ])
  })
})
