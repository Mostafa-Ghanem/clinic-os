import { patientLinkTokenSchema } from "@clinic-os/shared/previsit"
import { QueryClient } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import { renderApp } from "../../test-app.tsx"
import { linkFailure, takeLinkToken } from "./link.ts"
import { buildAnswers, EMPTY_ANSWERS } from "./page.tsx"

const TOKEN = `0195f2a0-6c1d-7a00-8000-0000000000b1.${"A".repeat(43)}`

describe("public pre-visit form", () => {
  it("takes the token out of the address once, and only a well-formed one", () => {
    const replace = vi.fn()
    const at = (hash: string) => ({ pathname: "/previsit", search: "", hash })
    expect(
      takeLinkToken(patientLinkTokenSchema, at(`#${TOKEN}`), replace),
    ).toBe(TOKEN)
    expect(replace).toHaveBeenCalledWith("/previsit")
    expect(
      takeLinkToken(patientLinkTokenSchema, at("#nonsense"), replace),
    ).toBeNull()
  })

  it("needs only the reason, and sends nothing that was left empty", () => {
    expect(buildAnswers(EMPTY_ANSWERS)).toEqual({
      ok: false,
      field: "complaint",
    })
    expect(
      buildAnswers({ ...EMPTY_ANSWERS, complaint: "synthetic cough" }),
    ).toEqual({
      ok: true,
      answers: { details: {}, medical: { complaint: "synthetic cough" } },
    })
    expect(
      buildAnswers({
        ...EMPTY_ANSWERS,
        complaint: "x",
        contactName: "Synthetic Contact",
      }),
    ).toEqual({ ok: false, field: "contact" })
  })

  it("reads an invalid, used and expired link the same way", () => {
    for (const status of [400, 404])
      expect(
        linkFailure(new ApiError(status, "NOT_FOUND", "errors.notFound")),
      ).toBe("invalid")
    expect(linkFailure(new TypeError("offline"))).toBe("network")
  })

  it("shows one message without a link, in the real app", async () => {
    const page = await renderApp("/previsit", new QueryClient())
    expect(page.match(/<h1/g)).toHaveLength(1)
    expect(page).toContain("هذا الرابط لا يعمل")
    expect(page).not.toContain("<textarea")
  })
})
