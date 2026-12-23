import { translate } from "@clinic-os/i18n"
import type { Service } from "@clinic-os/shared/services"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import {
  createService,
  deleteService,
  getServices,
  updateService,
} from "./api.ts"
import {
  buildServiceFormInput,
  ServiceForm,
  type ServiceFormValues,
  serviceToFormValues,
  submitServiceForm,
} from "./form.tsx"

const CLINIC_ID = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const SERVICE_ID = "0195f2a0-6c1d-7a00-8000-000000000001"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"
const NOW = "2026-01-01T00:00:00.000Z"

const SERVICE: Service = {
  id: SERVICE_ID,
  nameAr: "كشف",
  nameEn: "Consultation",
  kind: "consultation",
  durationMin: 30,
  pricePiastres: 125050,
  onlineVisible: true,
  providerIds: [],
  createdAt: NOW,
  updatedAt: NOW,
}

const CREATE_VALUES: ServiceFormValues = {
  nameAr: "كشف",
  nameEn: "",
  kind: "consultation",
  durationMin: "30",
  price: "",
  onlineVisible: false,
}

function withPrice(price: string): ServiceFormValues {
  return { ...CREATE_VALUES, price }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

describe("services form SSR", () => {
  it("renders the localized create form with the price label", () => {
    const markup = renderToStaticMarkup(
      <ServiceForm
        locale="ar"
        current={null}
        pending={false}
        onSave={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    )

    expect(markup).toContain('lang="ar" dir="rtl"')
    expect(markup).toContain(`>${translate("ar", "services.price")}</label>`)
    expect(markup).toContain(`>${translate("ar", "services.save")}</button>`)
  })

  it("prefills the edit form with the exact editable EGP value", () => {
    const markup = renderToStaticMarkup(
      <ServiceForm
        locale="ar"
        current={SERVICE}
        pending={false}
        onSave={() => Promise.resolve()}
        onCancel={() => undefined}
      />,
    )

    expect(markup).toContain('value="كشف"')
    expect(markup).toContain('value="1250.50"')
  })

  it("prefills values from the DTO without formatting the price", () => {
    expect(serviceToFormValues(SERVICE).price).toBe("1250.50")
    expect(serviceToFormValues(null).price).toBe("")
  })
})

describe("price and field validation", () => {
  it("submits Arabic-Indic price ١٢٥٠٫٥ as 125050 piastres", () => {
    const built = buildServiceFormInput(withPrice("١٢٥٠٫٥"), "create")

    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.save.mode).toBe("create")
      expect(built.save.input.pricePiastres).toBe(125050)
    }
  })

  it("marks 1,000 as a price field error with zero requests", async () => {
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal("fetch", fetchMock)

    const outcome = await submitServiceForm(
      withPrice("1,000"),
      "create",
      (save) =>
        save.mode === "create"
          ? createService(CLINIC_ID, save.input)
          : Promise.reject(new Error("unexpected edit")),
    )

    expect(outcome).toEqual({ status: "invalid", invalid: ["price"] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("omits providerIds from the create body and sends 125050", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: SERVICE }, 201))
    vi.stubGlobal("fetch", fetchMock)

    const built = buildServiceFormInput(withPrice("١٢٥٠٫٥"), "create")
    if (!built.ok || built.save.mode !== "create") {
      throw new Error("expected a valid create form")
    }
    const saved = await createService(CLINIC_ID, built.save.input)

    expect(saved).toEqual(SERVICE)
    const init = fetchMock.mock.calls[0]?.[1]
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(body.pricePiastres).toBe(125050)
    expect(Object.hasOwn(body, "providerIds")).toBe(false)
    expect(init?.method).toBe("POST")
  })
})

describe("save outcomes", () => {
  it("maps a 409 conflict to errors.conflict and keeps the form values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "CONFLICT",
              messageKey: "errors.conflict",
              requestId: REQUEST_ID,
            },
          },
          409,
        ),
      ),
    )
    const values: ServiceFormValues = {
      ...serviceToFormValues(SERVICE),
      nameAr: "كشف متابعة",
    }

    const outcome = await submitServiceForm(values, "edit", (save) =>
      save.mode === "edit"
        ? updateService(CLINIC_ID, SERVICE_ID, save.input)
        : Promise.reject(new Error("unexpected create")),
    )

    expect(outcome).toEqual({ status: "failed", messageKey: "errors.conflict" })
    expect(values.nameAr).toBe("كشف متابعة")
    expect(translate("ar", "errors.conflict")).toContain("البيانات")
  })

  it("sends the edit patch without providerIds", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse({ data: SERVICE }, 200))
    vi.stubGlobal("fetch", fetchMock)

    const outcome = await submitServiceForm(
      serviceToFormValues(SERVICE),
      "edit",
      (save) =>
        save.mode === "edit"
          ? updateService(CLINIC_ID, SERVICE_ID, save.input)
          : Promise.reject(new Error("unexpected create")),
    )

    expect(outcome).toEqual({ status: "saved" })
    const init = fetchMock.mock.calls[0]?.[1]
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>
    expect(Object.hasOwn(body, "providerIds")).toBe(false)
    expect(body.pricePiastres).toBe(125050)
    expect(init?.method).toBe("PATCH")
  })

  it("deletes with a 204 response and no body parse", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(deleteService(CLINIC_ID, SERVICE_ID)).resolves.toBeUndefined()
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("DELETE")
  })

  it("rejects a conflict as an ApiError with the translated message key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "CONFLICT",
              messageKey: "errors.conflict",
              requestId: REQUEST_ID,
            },
          },
          409,
        ),
      ),
    )

    const error = await deleteService(CLINIC_ID, SERVICE_ID).catch(
      (caught: unknown) => caught,
    )
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 409, messageKey: "errors.conflict" })
  })

  it("requests a page with an encoded clinic path and pageSize 20", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse(
          { data: [SERVICE], page: 2, pageSize: 20, total: 21 },
          200,
        ),
      )
    vi.stubGlobal("fetch", fetchMock)

    const list = await getServices(CLINIC_ID, 2)

    expect(list.total).toBe(21)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/v1/clinics/${CLINIC_ID}/services?page=2&pageSize=20`,
    )
  })
})
