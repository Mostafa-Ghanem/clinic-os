import { translate } from "@clinic-os/i18n"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { StaffMembership, StaffSession } from "./clinic-session.tsx"
import {
  ClinicSession,
  getStaffSession,
  restoreSessionAfterClinicSwitch,
  STAFF_SESSION_QUERY_KEY,
  StaffSignInForm,
  signInStaff,
  signOutStaff,
} from "./clinic-session.tsx"

const USER = "22222222-2222-7222-8222-222222222222"
const A = "11111111-1111-7111-8111-111111111111"
const B = "33333333-3333-7333-8333-333333333333"
const A_NAME = "عيادة تجريبية"
const B_NAME = `${A_NAME} ب`
const membershipA: StaffMembership = {
  clinicId: A,
  clinicName: A_NAME,
  role: "owner",
}
const session = (memberships: StaffMembership[]): StaffSession => ({
  userId: USER,
  clinicIds: memberships.map(({ clinicId }) => clinicId),
  memberships,
})
const response = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status })
const ok = (data: unknown) => response(200, { data })
const render = (data: StaffSession | null) => {
  const client = new QueryClient()
  client.setQueryData(STAFF_SESSION_QUERY_KEY, data)
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ClinicSession locale="ar" />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("staff clinic session", () => {
  it("turns a session 401 into signed-out state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        response(401, {
          error: {
            code: "UNAUTHENTICATED",
            messageKey: "errors.unauthenticated",
            requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          },
        }),
      ),
    )
    await expect(getStaffSession()).resolves.toBeNull()
    expect(render(null)).toContain(translate("ar", "app.signIn"))
  })

  it("posts exact sign-in JSON and shows the returned clinic", async () => {
    const credentials = {
      email: "owner-a@example.test",
      password: "synthetic-password-123",
    }
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ userId: USER }))
      .mockResolvedValueOnce(ok(session([membershipA])))
    vi.stubGlobal("fetch", fetchMock)
    await signInStaff(credentials)
    const result = await getStaffSession()
    expect(result).toEqual(session([membershipA]))
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/v1/auth/sign-in",
      "/v1/auth/session",
    ])
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      credentials: "same-origin",
      body: JSON.stringify(credentials),
    })
    expect(render(result)).toContain(A_NAME)
    expect(render(result)).toContain('value="0" selected=""')
    expect(render(result)).not.toContain(A)
  })

  it("lists multiple clinics without selecting one", () => {
    const markup = render(
      session([
        membershipA,
        { clinicId: B, clinicName: B_NAME, role: "doctor" },
      ]),
    )
    expect(markup).toContain(A_NAME)
    expect(markup).toContain(B_NAME)
    expect(markup).toContain('value="" selected=""')
    expect(markup).not.toContain(A)
    expect(markup).not.toContain(B)
  })

  it("clears clinic cache on switch and sign-out", async () => {
    const client = new QueryClient()
    const data = session([membershipA])
    client.setQueryData(STAFF_SESSION_QUERY_KEY, data)
    client.setQueryData(["clinic-data", A], ["synthetic"])
    restoreSessionAfterClinicSwitch(client, data)
    expect(client.getQueryData(["clinic-data", A])).toBeUndefined()
    expect(client.getQueryData(STAFF_SESSION_QUERY_KEY)).toEqual(data)
    client.setQueryData(["clinic-data", A], ["synthetic"])
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", fetchMock)
    await signOutStaff(client)
    expect(fetchMock).toHaveBeenCalledWith("/v1/auth/sign-out", {
      credentials: "same-origin",
      method: "POST",
    })
    expect(client.getQueryData(STAFF_SESSION_QUERY_KEY)).toBeNull()
    expect(client.getQueryData(["clinic-data", A])).toBeUndefined()
  })

  it("server-renders localized sign-in fields and status", () => {
    const markup = renderToStaticMarkup(
      <StaffSignInForm
        locale="ar"
        busy={false}
        statusKey="services.loading"
        onSubmit={() => undefined}
      />,
    )
    expect(markup).toContain(translate("ar", "app.email"))
    expect(markup).toContain(translate("ar", "app.password"))
    expect(markup).toContain(translate("ar", "services.loading"))
    expect(markup).toContain('type="password"')
  })
})
