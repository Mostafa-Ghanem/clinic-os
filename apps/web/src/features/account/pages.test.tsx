import { translate } from "@clinic-os/i18n"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  STAFF_SESSION_QUERY_KEY,
  type StaffSession,
} from "../../clinic-session.tsx"
import arMessages from "./ar.json" with { type: "json" }
import {
  AcceptInvitePage,
  acceptInvite,
  changeOwnPassword,
  clearSessionAfterPasswordChange,
  consumeFragment,
  OwnPasswordPage,
  parseInviteFragment,
  parseResetFragment,
  resetStaffPassword,
  StaffResetPage,
  validateNewPassword,
} from "./pages.tsx"

const CLINIC = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const USER_ID = "0195f2a0-6c1d-7a00-8000-0000000000u1".replace("u", "a")
const REQUEST_ID = "0195f2a0-6c1d-4a00-8000-000000000001"
const TOKEN = "abcdefghijklmnop_1234567890_ABCDEFGHIJKLMNO"

const SESSION: StaffSession = {
  userId: USER_ID,
  clinicIds: [CLINIC],
  memberships: [
    { clinicId: CLINIC, clinicName: "عيادة تجريبية", role: "doctor" },
  ],
}

function seededSessionClient(session: StaffSession | null) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  client.setQueryData(STAFF_SESSION_QUERY_KEY, session)
  return client
}

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function errorResponse(
  code: "FORBIDDEN" | "CONFLICT" | "INVITE_UNAVAILABLE",
  messageKey: string,
  status: number,
) {
  return jsonResponse(
    {
      error: {
        code,
        messageKey,
        requestId: REQUEST_ID,
      },
    },
    status,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("fragment parsing and history scrubbing", () => {
  it("scrubs the fragment immediately before any request and rejects missing/malformed fragments", () => {
    const replace = vi.fn()
    const parsed = consumeFragment(
      parseInviteFragment,
      {
        pathname: "/staff/accept-invite",
        search: "",
        hash: `#clinicId=${CLINIC}&token=${TOKEN}`,
      },
      replace,
    )
    expect(parsed).toEqual({ clinicId: CLINIC, token: TOKEN })
    expect(replace).toHaveBeenCalledWith("/staff/accept-invite")

    const resetParsed = consumeFragment(
      parseResetFragment,
      {
        pathname: "/staff/reset-password",
        search: "",
        hash: `#token=${TOKEN}`,
      },
      replace,
    )
    expect(resetParsed).toEqual({ token: TOKEN })
    expect(replace).toHaveBeenCalledWith("/staff/reset-password")

    const invalidMarkup = renderToStaticMarkup(
      <QueryClientProvider client={seededSessionClient(null)}>
        <AcceptInvitePage
          locale="ar"
          initialLocation={{
            pathname: "/staff/accept-invite",
            search: "",
            hash: "#clinicId=bad",
          }}
          replaceHistory={replace}
        />
      </QueryClientProvider>,
    )
    expect(invalidMarkup).toContain(arMessages.unavailable)
  })

  it("validates 12-128 char passwords with spaces preserved and rejects mismatch or 11 chars", () => {
    expect(validateNewPassword("short 11 ch", "short 11 ch")).toBe("length")
    expect(validateNewPassword("valid pass 12", "different 123")).toBe(
      "mismatch",
    )
    expect(validateNewPassword("valid pass 12", "valid pass 12")).toBeNull()
  })
})

describe("AcceptInvitePage, StaffResetPage and OwnPasswordPage", () => {
  it("renders the signed-out form, and asks another signed-in user to sign out first", async () => {
    const signedOutMarkup = renderToStaticMarkup(
      <QueryClientProvider client={seededSessionClient(null)}>
        <AcceptInvitePage
          locale="ar"
          initialLocation={{
            pathname: "/staff/accept-invite",
            search: "",
            hash: `#clinicId=${CLINIC}&token=${TOKEN}`,
          }}
          replaceHistory={vi.fn()}
        />
      </QueryClientProvider>,
    )
    expect(signedOutMarkup).toContain(arMessages.acceptTitle)
    expect(signedOutMarkup).toContain(arMessages.haveAccount)
    expect(signedOutMarkup).toContain('name="name"')

    const signedInMarkup = renderToStaticMarkup(
      <QueryClientProvider client={seededSessionClient(SESSION)}>
        <AcceptInvitePage
          locale="ar"
          initialLocation={{
            pathname: "/staff/accept-invite",
            search: "",
            hash: `#clinicId=${CLINIC}&token=${TOKEN}`,
          }}
          replaceHistory={vi.fn()}
        />
      </QueryClientProvider>,
    )
    // A session that was already open never sees a join button or a raw ID.
    expect(signedInMarkup).toContain(arMessages.signOutContinue)
    expect(signedInMarkup).toContain("عيادة تجريبية")
    expect(signedInMarkup).not.toContain(USER_ID)
    expect(signedInMarkup).not.toContain(`${arMessages.acceptTitle}</button>`)
    expect(signedInMarkup).not.toContain('name="name"')

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(jsonResponse({ data: { ok: true } }, 200))
      .mockResolvedValueOnce(jsonResponse({ data: { ok: true } }, 200))
    vi.stubGlobal("fetch", fetchMock)

    await acceptInvite({
      clinicId: CLINIC,
      token: TOKEN,
      name: "طبيب تجريبي",
      password: "valid pass 12",
    })
    await acceptInvite({ clinicId: CLINIC, token: TOKEN })

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe("/v1/auth/accept-invite")
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
      clinicId: CLINIC,
      token: TOKEN,
      name: "طبيب تجريبي",
      password: "valid pass 12",
    })
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      clinicId: CLINIC,
      token: TOKEN,
    })
  })

  it("maps 403, 409 and 410 on accept-invite and sends reset/change tokens only in body", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        errorResponse("FORBIDDEN", "errors.forbidden", 403),
      )
      .mockResolvedValueOnce(errorResponse("CONFLICT", "errors.conflict", 409))
      .mockResolvedValueOnce(
        errorResponse("INVITE_UNAVAILABLE", "errors.inviteUnavailable", 410),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)

    await expect(
      acceptInvite({ clinicId: CLINIC, token: TOKEN }),
    ).rejects.toMatchObject({ status: 403 })
    await expect(
      acceptInvite({ clinicId: CLINIC, token: TOKEN }),
    ).rejects.toMatchObject({ status: 409 })
    await expect(
      acceptInvite({ clinicId: CLINIC, token: TOKEN }),
    ).rejects.toMatchObject({ status: 410 })

    await resetStaffPassword({ token: TOKEN, newPassword: "valid pass 12" })
    expect(String(fetchMock.mock.calls[3]?.[0])).toBe(
      "/v1/auth/staff-password-reset",
    )
    expect(JSON.parse(String(fetchMock.mock.calls[3]?.[1]?.body))).toEqual({
      token: TOKEN,
      newPassword: "valid pass 12",
    })

    await changeOwnPassword({
      currentPassword: "old password 1",
      newPassword: "valid pass 12",
    })
    expect(String(fetchMock.mock.calls[4]?.[0])).toBe(
      "/v1/auth/change-password",
    )
  })

  it("clears query cache on password change and gates OwnPasswordPage when signed out", () => {
    const client = seededSessionClient(SESSION)
    client.setQueryData(["patients", CLINIC, "list"], [])
    clearSessionAfterPasswordChange(client)
    expect(client.getQueryData(["patients", CLINIC, "list"])).toBeUndefined()
    expect(client.getQueryData(STAFF_SESSION_QUERY_KEY)).toBeNull()

    const signedOutOwn = renderToStaticMarkup(
      <QueryClientProvider client={seededSessionClient(null)}>
        <OwnPasswordPage locale="ar" />
      </QueryClientProvider>,
    )
    expect(signedOutOwn).toContain(translate("ar", "errors.unauthenticated"))

    const resetMarkup = renderToStaticMarkup(
      <QueryClientProvider client={seededSessionClient(null)}>
        <StaffResetPage
          locale="ar"
          initialLocation={{
            pathname: "/staff/reset-password",
            search: "",
            hash: `#token=${TOKEN}`,
          }}
          replaceHistory={vi.fn()}
        />
      </QueryClientProvider>,
    )
    expect(resetMarkup).toContain(arMessages.resetTitle)
  })
})
