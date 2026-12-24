import { afterEach, describe, expect, it, vi } from "vitest"
import { renderApp } from "../../test-app.tsx"
import { registerOwner, suggestSlug, validOwnerDraft } from "./page.tsx"

const draft = {
  name: "Synthetic Owner",
  email: "owner@example.invalid",
  password: "synthetic-password-1",
  clinicName: "Synthetic Clinic",
  clinicSlug: "synthetic-clinic",
}
const CODE = "synthetic-setup-code"

afterEach(() => vi.unstubAllGlobals())

describe("owner registration", () => {
  it("is a public page with a hidden setup code and no staff frame", async () => {
    const page = await renderApp("/staff/register")
    expect(page.match(/<h1/g)).toHaveLength(1)
    expect(page).toContain("رمز الإعداد")
    expect(page.match(/type="password"/g)).toHaveLength(2)
    expect(page).not.toContain("staff-tabs")
  })

  it("suggests a short name from Latin text only", () => {
    expect(suggestSlug("  Dr. Sara's Clinic!  ")).toBe("dr-sara-s-clinic")
    expect(suggestSlug("عيادة النور")).toBe("")
  })

  it("checks the fields before anything is sent", () => {
    expect(validOwnerDraft(draft, CODE)).toBe(true)
    expect(validOwnerDraft(draft, "")).toBe(false)
    expect(validOwnerDraft({ ...draft, password: "short" }, CODE)).toBe(false)
    expect(validOwnerDraft({ ...draft, clinicSlug: "a--b" }, CODE)).toBe(false)
  })

  it("sends the code in its header only, and names each refusal", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 201 }))
      .mockResolvedValueOnce(new Response("{}", { status: 403 }))
      .mockResolvedValueOnce(new Response("{}", { status: 409 }))
      .mockRejectedValueOnce(new TypeError("offline"))
    vi.stubGlobal("fetch", fetcher)
    expect(await registerOwner(draft, CODE)).toBeNull()
    expect(await registerOwner(draft, CODE)).toBe("refused")
    expect(await registerOwner(draft, CODE)).toBe("taken")
    expect(await registerOwner(draft, CODE)).toBe("failed")
    const [url, init] = fetcher.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("/v1/auth/register-owner")
    expect(String(init.body)).not.toContain(CODE)
    expect(new Headers(init.headers).get("x-clinic-bootstrap")).toBe(CODE)
  })
})
