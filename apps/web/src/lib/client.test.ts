import { moneySchema } from "@clinic-os/shared/base"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ApiError,
  apiRequest,
  formatCairoDate,
  formatCairoDateTime,
  formatCairoTime,
  formatCalendarDate,
  formatEgp,
  parseEgp,
  toAsciiDigits,
} from "./client.ts"

const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("toAsciiDigits", () => {
  it("converts Arabic-Indic and Extended Arabic-Indic digits only", () => {
    expect(toAsciiDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789")
    expect(toAsciiDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789")
    expect(toAsciiDigits("سعر ١٢٥٠٫٥٠ EGP +20")).toBe("سعر 1250٫50 EGP +20")
  })
})

describe("parseEgp", () => {
  it.each<[string, number | null]>([
    ["1250.50", 125050],
    [" ١٢٥٠٫٥ ", 125050],
    ["۰٫۰۵", 5],
    ["0", 0],
    ["21474836.47", 2147483647],
    [".5", null],
    ["1.", null],
    ["1e2", null],
    ["10.001", null],
    ["-1", null],
    ["+1", null],
    ["21474836.48", null],
    ["1,000", null],
    ["", null],
    ["   ", null],
  ])("parses %j -> %j", (input, expected) => {
    expect(parseEgp(input)).toBe(expected)
  })
})

describe("formatEgp", () => {
  it("formats negative, zero, and max safe integer piastres accurately", () => {
    const negative = formatEgp(-10, "en")
    expect(negative).toContain("0.10")
    expect(negative).toMatch(/[-−]/)

    const maxSafe = formatEgp(9007199254740991, "en")
    expect(maxSafe).toContain("90,071,992,547,409.91")

    expect(formatEgp(125050, "ar")).toContain("1,250.50")
    expect(() => formatEgp(12.5, "en")).toThrow(RangeError)
  })
})

describe("Cairo and calendar date formatters", () => {
  it("formats Cairo winter and summer instants in 24-hour Gregorian format", () => {
    expect(formatCairoTime("2026-01-07T22:30:00.000Z", "en")).toBe("00:30")
    expect(formatCairoDate("2026-01-07T22:30:00.000Z", "en")).toContain("Jan 8")
    expect(formatCairoDateTime("2026-01-07T22:30:00.000Z", "en")).toMatch(
      /Jan 8.*00:30/,
    )
    expect(formatCairoTime("2026-07-07T07:00:00.000Z", "en")).toBe("10:00")
    expect(formatCairoDate("2026-01-07T22:30:00.000Z", "ar")).toContain("يناير")
  })

  it("formats calendar dates without shifting under America/Los_Angeles TZ", () => {
    const previousTz = process.env.TZ
    process.env.TZ = "America/Los_Angeles"
    try {
      expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(
        "America/Los_Angeles",
      )
      const en = formatCalendarDate("2010-01-01", "en")
      expect(en).toContain("January")
      expect(en).toContain("1")
      expect(en).toContain("2010")
      expect(en).not.toContain("2009")

      const ar = formatCalendarDate("2010-01-01", "ar")
      expect(ar).toContain("يناير")
      expect(ar).toContain("2010")
      expect(() => formatCalendarDate("2026-02-29", "en")).toThrow(RangeError)
    } finally {
      if (previousTz === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = previousTz
      }
    }
  })
})

describe("apiRequest", () => {
  const itemSchema = {
    parse(input: unknown): { data: { id: string } } {
      if (
        typeof input === "object" &&
        input !== null &&
        "data" in input &&
        typeof input.data === "object" &&
        input.data !== null &&
        "id" in input.data &&
        typeof input.data.id === "string"
      ) {
        return { data: { id: input.data.id } }
      }
      throw new Error("Invalid shape")
    },
  }

  it("sends same-origin JSON request without Origin and parses 200 data", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ data: { id: "svc-1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    const result = await apiRequest("/v1/services", itemSchema, {
      method: "POST",
      body: { pricePiastres: 125050 },
    })

    expect(result).toEqual({ data: { id: "svc-1" } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [calledPath, calledInit] = fetchMock.mock.calls[0] ?? []
    expect(calledPath).toBe("/v1/services")
    expect(calledInit?.credentials).toBe("same-origin")
    expect(calledInit?.method).toBe("POST")
    expect(calledInit?.body).toBe(JSON.stringify({ pricePiastres: 125050 }))
    const headers = new Headers(calledInit?.headers)
    expect(headers.get("Content-Type")).toBe("application/json")
    expect(headers.has("Origin")).toBe(false)
  })

  it("accepts a shared Zod schema without importing zod", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(125050), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    )
    vi.stubGlobal("fetch", fetchMock)

    expect(await apiRequest("/v1/price", moneySchema)).toBe(125050)
    expect(fetchMock).toHaveBeenCalledWith("/v1/price", {
      credentials: "same-origin",
    })
  })

  it("maps 409 error envelope to ApiError with details", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT",
              messageKey: "errors.conflict",
              requestId: REQUEST_ID,
              details: [{ path: "body.name", code: "duplicate" }],
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        ),
      ),
    )

    const error = await apiRequest("/v1/services", itemSchema).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 409,
      code: "CONFLICT",
      messageKey: "errors.conflict",
      details: [{ path: "body.name", code: "duplicate" }],
    })
  })

  it("maps HTML 502, unknown error shape, and schema failure to INTERNAL_ERROR without leaking body or URL", async () => {
    const secretHtml = "<html>502 Secret Upstream Trace</html>"
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(secretHtml, { status: 502 }))
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: "bad" }), { status: 500 }),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ data: { wrong: true } }), {
            status: 200,
          }),
        ),
    )

    const htmlErr = await apiRequest("/v1/secret-path", itemSchema).catch(
      (caught: unknown) => caught,
    )
    expect(htmlErr).toBeInstanceOf(ApiError)
    expect(htmlErr).toMatchObject({
      status: 502,
      code: "INTERNAL_ERROR",
      messageKey: "errors.internal",
      details: undefined,
    })
    expect(String(htmlErr)).not.toContain("Secret Upstream")
    expect(String(htmlErr)).not.toContain("/v1/secret-path")

    const unknownErr = await apiRequest("/v1/x", itemSchema).catch(
      (caught: unknown) => caught,
    )
    expect(unknownErr).toMatchObject({
      status: 500,
      code: "INTERNAL_ERROR",
      messageKey: "errors.internal",
    })

    const schemaErr = await apiRequest("/v1/x", itemSchema).catch(
      (caught: unknown) => caught,
    )
    expect(schemaErr).toMatchObject({
      status: 200,
      code: "INTERNAL_ERROR",
      messageKey: "errors.internal",
    })
  })

  it("maps rejected fetch to ApiError with status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockRejectedValue(new TypeError("network down")),
    )

    const error = await apiRequest("/v1/x", itemSchema).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 0,
      code: "INTERNAL_ERROR",
      messageKey: "errors.internal",
    })
  })

  it("returns undefined for 204 with schema null without parsing", async () => {
    const jsonSpy = vi.fn()
    const response = new Response(null, { status: 204 })
    Object.defineProperty(response, "json", { value: jsonSpy })
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(response))

    const result = await apiRequest("/v1/services/1", null, {
      method: "DELETE",
    })
    expect(result).toBeUndefined()
    expect(jsonSpy).not.toHaveBeenCalled()
  })

  it("rethrows AbortError unchanged", async () => {
    const abortError = new DOMException("Aborted", "AbortError")
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(abortError)
    vi.stubGlobal("fetch", fetchMock)

    const controller = new AbortController()
    await expect(
      apiRequest("/v1/x", itemSchema, { signal: controller.signal }),
    ).rejects.toBe(abortError)
    expect(fetchMock).toHaveBeenCalledWith("/v1/x", {
      credentials: "same-origin",
      signal: controller.signal,
    })
  })

  it.each(["https://example.test/v1/x", "//example.test/v1/x", "/health"])(
    "rejects invalid path %s with zero fetch calls",
    async (badPath) => {
      const fetchMock = vi.fn<typeof fetch>()
      vi.stubGlobal("fetch", fetchMock)

      await expect(apiRequest(badPath, itemSchema)).rejects.toThrow()
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it("keeps JSON body behavior unchanged and sends File unmodified with its MIME type", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { id: "json-1" } }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { id: "file-1" } }), {
          status: 201,
        }),
      )
    vi.stubGlobal("fetch", fetchMock)

    await apiRequest("/v1/items", itemSchema, {
      method: "POST",
      body: { name: "test" },
    })
    expect(fetchMock).toHaveBeenNthCalledWith(1, "/v1/items", {
      credentials: "same-origin",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "test" }),
    })

    const file = new File([new Uint8Array([1, 2, 3])], "scan.pdf", {
      type: "application/pdf",
    })
    const uploaded = await apiRequest("/v1/files", itemSchema, {
      method: "POST",
      body: file,
    })
    expect(uploaded).toEqual({ data: { id: "file-1" } })
    expect(fetchMock).toHaveBeenNthCalledWith(2, "/v1/files", {
      credentials: "same-origin",
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: file,
    })
  })

  it("refuses a File or Blob with an empty MIME type before any request", async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const emptyTypeFile = new File([new Uint8Array([1, 2])], "unknown.bin", {
      type: "",
    })
    await expect(
      apiRequest("/v1/files", itemSchema, {
        method: "POST",
        body: emptyTypeFile,
      }),
    ).rejects.toThrow("Missing content type")
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("maps an API error on a File upload like any other request", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "VALIDATION_ERROR",
            messageKey: "errors.validation",
            requestId: REQUEST_ID,
          },
        }),
        { status: 400 },
      ),
    )
    vi.stubGlobal("fetch", fetchMock)

    const file = new File([new Uint8Array([1, 2])], "bad.pdf", {
      type: "application/pdf",
    })
    const error = await apiRequest("/v1/files", itemSchema, {
      method: "POST",
      body: file,
    }).catch((caught: unknown) => caught)

    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({
      status: 400,
      code: "VALIDATION_ERROR",
      messageKey: "errors.validation",
    })
  })
})
