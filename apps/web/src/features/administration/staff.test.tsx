import { translate } from "@clinic-os/i18n"
import type {
  AdminStaffDto,
  PendingInvitation,
} from "@clinic-os/shared/administration"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "../../lib/client.ts"
import arStaff from "./staff/ar.json" with { type: "json" }
import enStaff from "./staff/en.json" with { type: "json" }
import {
  buildInviteLink,
  buildRolePatch,
  canManageStaff,
  getPendingInvitations,
  getStaffList,
  issueStaffInvitation,
  issueStaffPasswordReset,
  NON_OWNER_ROLES,
  patchStaffMember,
  revokeStaffInvitation,
  StaffPage,
} from "./staff.tsx"

const CLINIC_A = "0195f2a0-6c1d-7a00-8000-0000000000c1"
const OWNER_MEM = "0195f2a0-6c1d-7a00-8000-000000000011"
const OWNER_USER = "0195f2a0-6c1d-7a00-8000-000000000021"
const SEC_MEM = "0195f2a0-6c1d-7a00-8000-000000000012"
const SEC_USER = "0195f2a0-6c1d-7a00-8000-000000000022"
const INACTIVE_MEM = "0195f2a0-6c1d-7a00-8000-000000000013"
const INACTIVE_USER = "0195f2a0-6c1d-7a00-8000-000000000023"
const INVITE_1 = "0195f2a0-6c1d-7a00-8000-000000000031"
const REQUEST_ID = "c8081953-2181-4436-8fc6-3c3c50ad50ab"
const TOKEN = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
const EXPIRES = "2026-01-08T10:00:00.000Z"

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  })
}

function seededClient(
  staff: readonly AdminStaffDto[],
  pending: readonly PendingInvitation[] = [],
): QueryClient {
  const client = new QueryClient()
  client.setQueryData(["administration", CLINIC_A, "staff", 1], {
    data: [...staff],
    page: 1,
    pageSize: 20,
    total: staff.length,
  })
  client.setQueryData(["administration", CLINIC_A, "staff-invitations"], {
    data: [...pending],
  })
  return client
}

describe("owner staff and invitation controls", () => {
  it("shows revoke without its confirmation and makes no request on render", () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    const ownerOnly: AdminStaffDto[] = [
      {
        membershipId: OWNER_MEM,
        userId: OWNER_USER,
        name: "د. أحمد علي",
        role: "owner",
        active: true,
      },
    ]
    const client = seededClient(ownerOnly, [
      {
        id: INVITE_1,
        email: "nurse@example.test",
        role: "nurse",
        managed: false,
        expiresAt: EXPIRES,
      },
    ])

    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <StaffPage
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain("إلغاء الدعوة")
    expect(html).not.toContain(arStaff.confirmRevoke)
    expect(html).not.toContain('role="alertdialog"')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("has the revoke confirmation copy in both locales", () => {
    expect(arStaff.confirmRevoke).toBe("تأكيد إلغاء الدعوة؟")
    expect(enStaff.confirmRevoke).toBe("Confirm invitation revocation?")
  })

  it("renders five invite choices for owner and no edit controls on owner row", () => {
    const ownerOnly: AdminStaffDto[] = [
      {
        membershipId: OWNER_MEM,
        userId: OWNER_USER,
        name: "د. أحمد علي",
        role: "owner",
        active: true,
      },
    ]
    const client = seededClient(ownerOnly, [
      {
        id: INVITE_1,
        email: "nurse@example.test",
        role: "nurse",
        managed: true,
        expiresAt: EXPIRES,
      },
    ])

    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <StaffPage
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain('dir="rtl"')
    expect(NON_OWNER_ROLES).toHaveLength(5)
    for (const role of NON_OWNER_ROLES) {
      expect(html).toContain(`value="${role}"`)
    }
    expect(html).toContain("د. أحمد علي")
    expect(html).not.toContain("إيقاف العضوية")
    expect(html).not.toContain("إعادة تعيين كلمة المرور")
    expect(html).not.toContain("حفظ الدور")
    expect(html).toContain("nurse@example.test")
    expect(html).toContain("إلغاء الدعوة")
  })

  it("renders reactivate for inactive non-owner row and controls for active non-owner row", () => {
    const members: AdminStaffDto[] = [
      {
        membershipId: SEC_MEM,
        userId: SEC_USER,
        name: "سارة محمود",
        role: "secretary",
        active: true,
      },
      {
        membershipId: INACTIVE_MEM,
        userId: INACTIVE_USER,
        name: "طارق حسن",
        role: "accountant",
        active: false,
      },
    ]
    const client = seededClient(members)
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <StaffPage
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "owner" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain("إيقاف العضوية")
    expect(html).toContain("إعادة تعيين كلمة المرور")
    expect(html).toContain("إعادة التفعيل")
  })

  it("forbids secretary with zero network requests", () => {
    const fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
    expect(canManageStaff("secretary")).toBe(false)

    const client = new QueryClient()
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <StaffPage
          locale="ar"
          membership={{ clinicId: CLINIC_A, role: "secretary" }}
        />
      </QueryClientProvider>,
    )

    expect(html).toContain(translate("ar", "errors.forbidden"))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("validates role patch strictly and requires printed name for doctor", () => {
    expect(buildRolePatch("doctor", "   ")).toBeNull()
    expect(buildRolePatch("doctor", " د. ليلى ")).toEqual({
      action: "role",
      role: "doctor",
      providerName: "د. ليلى",
    })
    expect(buildRolePatch("secretary", "ignored")).toEqual({
      action: "role",
      role: "secretary",
    })
  })

  it("puts clinicId and token only after # in invite link", () => {
    const link = buildInviteLink(CLINIC_A, TOKEN)
    const [pathAndQuery, hash] = link.split("#")
    expect(pathAndQuery).toBe("/staff/accept-invite")
    expect(hash).toBe(`clinicId=${CLINIC_A}&token=${TOKEN}`)
  })

  it("calls staff, invite, revoke, and password-reset endpoints via mocked fetch", async () => {
    const fetchMock = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString()
        if (url.endsWith("/staff?page=1&pageSize=20")) {
          return jsonResponse({ data: [], page: 1, pageSize: 20, total: 0 })
        }
        if (url.endsWith(`/staff/${SEC_MEM}`) && init?.method === "PATCH") {
          return jsonResponse({
            data: {
              membershipId: SEC_MEM,
              userId: SEC_USER,
              name: "سارة محمود",
              role: "nurse",
              active: true,
            },
          })
        }
        if (url.endsWith("/staff-invitations") && init?.method === "POST") {
          return jsonResponse(
            { data: { clinicId: CLINIC_A, token: TOKEN, expiresAt: EXPIRES } },
            201,
          )
        }
        if (url.endsWith("/staff/managed-invites") && init?.method === "POST") {
          return jsonResponse(
            { data: { clinicId: CLINIC_A, token: TOKEN, expiresAt: EXPIRES } },
            201,
          )
        }
        if (url.endsWith("/staff-invitations")) {
          return jsonResponse({ data: [] })
        }
        if (url.endsWith(`/staff-invitations/${INVITE_1}/revoke`)) {
          return new Response(null, { status: 204 })
        }
        if (url.endsWith(`/staff/${SEC_MEM}/password-reset`)) {
          return jsonResponse(
            {
              error: {
                code: "NOT_FOUND",
                message: "Not managed",
                requestId: REQUEST_ID,
              },
            },
            404,
          )
        }
        return jsonResponse({}, 500)
      },
    )
    vi.stubGlobal("fetch", fetchMock)

    const list = await getStaffList(CLINIC_A, 1)
    expect(list.total).toBe(0)

    const patched = await patchStaffMember(CLINIC_A, SEC_MEM, {
      action: "role",
      role: "nurse",
    })
    expect(patched.role).toBe("nurse")

    const unmanaged = await issueStaffInvitation(CLINIC_A, {
      email: "a@example.test",
      role: "secretary",
      managed: false,
    })
    expect(unmanaged.token).toBe(TOKEN)

    const managed = await issueStaffInvitation(CLINIC_A, {
      email: "b@example.test",
      role: "nurse",
      managed: true,
    })
    expect(managed.clinicId).toBe(CLINIC_A)

    const pending = await getPendingInvitations(CLINIC_A)
    expect(pending.data).toEqual([])

    const revoked = await revokeStaffInvitation(CLINIC_A, INVITE_1)
    expect(revoked).toBeUndefined()

    await expect(issueStaffPasswordReset(CLINIC_A, SEC_MEM)).rejects.toThrow(
      ApiError,
    )
  })
})
