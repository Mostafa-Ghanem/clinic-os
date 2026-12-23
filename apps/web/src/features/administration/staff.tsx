import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  type AdminStaffDto,
  adminStaffDtoSchema,
  type NonOwnerRole,
  nonOwnerRoleSchema,
  type PendingInvitation,
  pendingInvitationSchema,
  type StaffPatch,
  staffPatchSchema,
} from "@clinic-os/shared/administration"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import {
  ApiError,
  apiRequest,
  formatCairoDateTime,
  type ResponseSchema,
} from "../../lib/client.ts"
import arMessages from "./staff/ar.json" with { type: "json" }
import enMessages from "./staff/en.json" with { type: "json" }

const staffT = featureTranslator(arMessages, enMessages)
export type StaffKey = keyof typeof arMessages

const PAGE_SIZE = 20

export const NON_OWNER_ROLES: readonly NonOwnerRole[] =
  nonOwnerRoleSchema.options

const ROLE_KEYS: Readonly<Record<Role, StaffKey>> = {
  owner: "owner",
  doctor: "doctor",
  secretary: "secretary",
  nurse: "nurse",
  accountant: "accountant",
  branch_manager: "branch_manager",
}

export type StaffMembership = {
  readonly clinicId: string
  readonly role: Role
}

export type StaffPageProps = {
  readonly locale?: Locale | undefined
  readonly membership: StaffMembership
}

export type StaffListResponse = {
  readonly data: readonly AdminStaffDto[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

export type PendingInvitationListResponse = {
  readonly data: readonly PendingInvitation[]
}

export type IssuedInvite = {
  readonly clinicId: string
  readonly token: string
  readonly expiresAt: string
}

export type IssuedReset = {
  readonly resetPath: string
  readonly expiresAt: string
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function unwrapData(input: unknown): unknown {
  if (
    !isPlainRecord(input) ||
    !Object.hasOwn(input, "data") ||
    Object.keys(input).length !== 1
  ) {
    throw new TypeError("Invalid response envelope")
  }
  return input.data
}

function nonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`Invalid ${label}`)
  }
  return value
}

const staffListSchema: ResponseSchema<StaffListResponse> = {
  parse(input: unknown): StaffListResponse {
    if (
      !isPlainRecord(input) ||
      !Array.isArray(input.data) ||
      typeof input.page !== "number" ||
      typeof input.pageSize !== "number" ||
      typeof input.total !== "number"
    ) {
      throw new TypeError("Invalid staff list response")
    }
    return {
      data: input.data.map((item) => adminStaffDtoSchema.parse(item)),
      page: input.page,
      pageSize: input.pageSize,
      total: input.total,
    }
  },
}

const staffMemberSchema: ResponseSchema<AdminStaffDto> = {
  parse: (input: unknown) => adminStaffDtoSchema.parse(unwrapData(input)),
}

const pendingListSchema: ResponseSchema<PendingInvitationListResponse> = {
  parse(input: unknown): PendingInvitationListResponse {
    const data = unwrapData(input)
    if (!Array.isArray(data)) {
      throw new TypeError("Invalid pending invitations response")
    }
    return {
      data: data.map((item) => pendingInvitationSchema.parse(item)),
    }
  },
}

const issuedInviteSchema: ResponseSchema<IssuedInvite> = {
  parse(input: unknown): IssuedInvite {
    const data = unwrapData(input)
    if (!isPlainRecord(data)) {
      throw new TypeError("Invalid invite response")
    }
    return {
      clinicId: nonEmptyString(data.clinicId, "clinicId"),
      token: nonEmptyString(data.token, "token"),
      expiresAt: nonEmptyString(data.expiresAt, "expiresAt"),
    }
  },
}

const issuedResetSchema: ResponseSchema<IssuedReset> = {
  parse(input: unknown): IssuedReset {
    const data = unwrapData(input)
    if (!isPlainRecord(data)) {
      throw new TypeError("Invalid reset response")
    }
    return {
      resetPath: nonEmptyString(data.resetPath, "resetPath"),
      expiresAt: nonEmptyString(data.expiresAt, "expiresAt"),
    }
  },
}

export function canManageStaff(role: Role): boolean {
  return (
    hasPermission(role, "staff:manage") && hasPermission(role, "staff:invite")
  )
}

export function roleLabel(locale: Locale, role: Role): string {
  return staffT(locale, ROLE_KEYS[role])
}

export function buildInviteLink(clinicId: string, token: string): string {
  return `/staff/accept-invite#clinicId=${encodeURIComponent(clinicId)}&token=${encodeURIComponent(token)}`
}

export function buildRolePatch(
  role: NonOwnerRole,
  printedName: string,
): StaffPatch | null {
  const trimmed = printedName.trim()
  if (role === "doctor") {
    if (trimmed === "") {
      return null
    }
    return staffPatchSchema.parse({
      action: "role",
      role: "doctor",
      providerName: trimmed,
    })
  }
  return staffPatchSchema.parse({ action: "role", role })
}

export function getStaffList(
  clinicId: string,
  page: number,
  signal?: AbortSignal,
): Promise<StaffListResponse> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(PAGE_SIZE),
  })
  return apiRequest(
    `/v1/clinics/${clinicId}/staff?${params.toString()}`,
    staffListSchema,
    { signal },
  )
}

export function patchStaffMember(
  clinicId: string,
  membershipId: string,
  patch: StaffPatch,
): Promise<AdminStaffDto> {
  return apiRequest(
    `/v1/clinics/${clinicId}/staff/${membershipId}`,
    staffMemberSchema,
    { method: "PATCH", body: patch },
  )
}

export function getPendingInvitations(
  clinicId: string,
  signal?: AbortSignal,
): Promise<PendingInvitationListResponse> {
  return apiRequest(
    `/v1/clinics/${clinicId}/staff-invitations`,
    pendingListSchema,
    { signal },
  )
}

export function issueStaffInvitation(
  clinicId: string,
  input: {
    readonly email: string
    readonly role: NonOwnerRole
    readonly managed: boolean
  },
): Promise<IssuedInvite> {
  const path = input.managed
    ? `/v1/clinics/${clinicId}/staff/managed-invites`
    : `/v1/clinics/${clinicId}/staff-invitations`
  return apiRequest(path, issuedInviteSchema, {
    method: "POST",
    body: { email: input.email.trim(), role: input.role },
  })
}

export function revokeStaffInvitation(
  clinicId: string,
  invitationId: string,
): Promise<undefined> {
  return apiRequest(
    `/v1/clinics/${clinicId}/staff-invitations/${invitationId}/revoke`,
    null,
    { method: "POST" },
  )
}

export function issueStaffPasswordReset(
  clinicId: string,
  membershipId: string,
): Promise<IssuedReset> {
  return apiRequest(
    `/v1/clinics/${clinicId}/staff/${membershipId}/password-reset`,
    issuedResetSchema,
    { method: "POST" },
  )
}

function errorKeyFor(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

function toNonOwnerRole(role: Role): NonOwnerRole {
  return role === "owner" ? "secretary" : role
}

export function StaffPage({ locale = "ar", membership }: StaffPageProps) {
  const queryClient = useQueryClient()
  const [scopeClinicId, setScopeClinicId] = useState(membership.clinicId)
  const [page, setPage] = useState(1)
  const [email, setEmail] = useState("")
  const [inviteRole, setInviteRole] = useState<NonOwnerRole>("secretary")
  const [managed, setManaged] = useState(false)
  const [issuedLink, setIssuedLink] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [roleDrafts, setRoleDrafts] = useState<
    Readonly<Record<string, NonOwnerRole>>
  >({})
  const [doctorNames, setDoctorNames] = useState<
    Readonly<Record<string, string>>
  >({})
  const [pendingConfirm, setPendingConfirm] = useState<{
    readonly membershipId: string
    readonly action: "deactivate" | "reactivate"
  } | null>(null)
  const [pendingRevokeId, setPendingRevokeId] = useState<string | null>(null)
  const [rowNotice, setRowNotice] = useState<{
    readonly membershipId: string
    readonly message: string
  } | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  if (scopeClinicId !== membership.clinicId) {
    setScopeClinicId(membership.clinicId)
    setPage(1)
    setIssuedLink(null)
    setCopied(false)
    setPendingConfirm(null)
    setPendingRevokeId(null)
    setRowNotice(null)
    setActionError(null)
  }

  const allowed = canManageStaff(membership.role)
  const dir = direction(locale)
  const title = staffT(locale, "title")

  const staffQuery = useQuery({
    queryKey: ["administration", membership.clinicId, "staff", page],
    queryFn: ({ signal }) => getStaffList(membership.clinicId, page, signal),
    enabled: allowed,
    retry: false,
  })

  const pendingQuery = useQuery({
    queryKey: ["administration", membership.clinicId, "staff-invitations"],
    queryFn: ({ signal }) => getPendingInvitations(membership.clinicId, signal),
    enabled: allowed,
    retry: false,
  })

  const invalidateStaff = () => {
    void queryClient.invalidateQueries({
      queryKey: ["administration", membership.clinicId, "staff"],
    })
  }

  const invalidatePending = () => {
    void queryClient.invalidateQueries({
      queryKey: ["administration", membership.clinicId, "staff-invitations"],
    })
  }

  const inviteMutation = useMutation({
    mutationFn: (input: {
      readonly email: string
      readonly role: NonOwnerRole
      readonly managed: boolean
    }) => issueStaffInvitation(membership.clinicId, input),
    onSuccess: (result) => {
      setEmail("")
      setActionError(null)
      setCopied(false)
      setIssuedLink(buildInviteLink(result.clinicId, result.token))
      invalidatePending()
    },
    onError: (error) => {
      setActionError(translate(locale, errorKeyFor(error)))
    },
  })

  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) =>
      revokeStaffInvitation(membership.clinicId, invitationId),
    onSuccess: () => {
      setActionError(null)
      setPendingRevokeId(null)
      invalidatePending()
    },
    onError: (error) => {
      setActionError(translate(locale, errorKeyFor(error)))
    },
  })

  const staffPatchMutation = useMutation({
    mutationFn: (args: {
      readonly membershipId: string
      readonly patch: StaffPatch
    }) => patchStaffMember(membership.clinicId, args.membershipId, args.patch),
    onSuccess: () => {
      setPendingConfirm(null)
      setActionError(null)
      invalidateStaff()
    },
    onError: (error) => {
      setActionError(translate(locale, errorKeyFor(error)))
    },
  })

  const resetMutation = useMutation({
    mutationFn: (membershipId: string) =>
      issueStaffPasswordReset(membership.clinicId, membershipId),
    onSuccess: (result) => {
      setRowNotice(null)
      setActionError(null)
      setCopied(false)
      setIssuedLink(result.resetPath)
    },
    onError: (error, membershipId) => {
      if (error instanceof ApiError && error.status === 404) {
        setRowNotice({
          membershipId,
          message: staffT(locale, "notManaged"),
        })
        return
      }
      setActionError(translate(locale, errorKeyFor(error)))
    },
  })

  if (!allowed) {
    return (
      <section dir={dir} className="space-y-4">
        <h1 className="text-start text-xl font-semibold text-slate-900">
          {title}
        </h1>
        <p role="alert" className="text-sm text-red-700">
          {translate(locale, "errors.forbidden")}
        </p>
      </section>
    )
  }

  const roleOptions = NON_OWNER_ROLES.map((role) => ({
    value: role,
    label: roleLabel(locale, role),
  }))

  function handleInviteSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (email.trim() === "" || inviteMutation.isPending) {
      return
    }
    inviteMutation.mutate({ email, role: inviteRole, managed })
  }

  async function handleCopyLink() {
    if (issuedLink === null) {
      return
    }
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      await navigator.clipboard.writeText(issuedLink)
      setCopied(true)
    }
  }

  return (
    <section dir={dir} className="space-y-6">
      <h1 className="text-start text-xl font-semibold text-slate-900">
        {title}
      </h1>

      {actionError !== null ? (
        <p role="alert" className="text-sm text-red-700">
          {actionError}
        </p>
      ) : null}

      {issuedLink !== null ? (
        <div
          role="dialog"
          aria-label={staffT(locale, "oneTimeLinkTitle")}
          className="space-y-3 rounded-lg border border-sky-200 bg-sky-50 p-4"
        >
          <h2 className="text-start text-base font-semibold text-slate-900">
            {staffT(locale, "oneTimeLinkTitle")}
          </h2>
          <p className="text-start text-sm text-slate-700">
            {staffT(locale, "oneTimeLinkHint")}
          </p>
          <code
            dir="ltr"
            className="block overflow-x-auto rounded border border-slate-200 bg-white p-2 text-sm text-slate-900"
          >
            {issuedLink}
          </code>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => void handleCopyLink()}>
              {copied ? staffT(locale, "copied") : staffT(locale, "copy")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setIssuedLink(null)
                setCopied(false)
              }}
            >
              {translate(locale, "ui.close")}
            </Button>
          </div>
        </div>
      ) : null}

      <form
        onSubmit={handleInviteSubmit}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-4"
      >
        <h2 className="text-start text-base font-semibold text-slate-900">
          {staffT(locale, "invite")}
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            type="email"
            label={translate(locale, "app.email")}
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
            required
          />
          <Select
            label={staffT(locale, "role")}
            value={inviteRole}
            options={roleOptions}
            onChange={(event) => {
              const next = NON_OWNER_ROLES.find(
                (item) => item === event.currentTarget.value,
              )
              if (next !== undefined) {
                setInviteRole(next)
              }
            }}
          />
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-slate-900">
          <input
            type="checkbox"
            checked={managed}
            onChange={(event) => setManaged(event.currentTarget.checked)}
          />
          <span>{staffT(locale, "managed")}</span>
        </label>
        <p className="text-start text-sm text-slate-600">
          {staffT(locale, "managedHint")}
        </p>
        <Button type="submit" disabled={inviteMutation.isPending}>
          {staffT(locale, "invite")}
        </Button>
      </form>

      <div className="space-y-3">
        <h2 className="text-start text-base font-semibold text-slate-900">
          {title}
        </h2>
        {staffQuery.isPending ? (
          <p role="status" className="text-sm text-slate-600">
            {translate(locale, "services.loading")}
          </p>
        ) : staffQuery.error !== null ? (
          <div role="alert" className="space-y-2">
            <p className="text-sm text-red-700">
              {translate(locale, errorKeyFor(staffQuery.error))}
            </p>
            <Button
              variant="secondary"
              onClick={() => void staffQuery.refetch()}
            >
              {staffT(locale, "retry")}
            </Button>
          </div>
        ) : staffQuery.data.data.length === 0 ? (
          <p className="text-sm text-slate-600">{staffT(locale, "noStaff")}</p>
        ) : (
          <div className="space-y-3">
            {staffQuery.data.data.map((member) => {
              const isOwnerRow = member.role === "owner"
              const draftRole: NonOwnerRole =
                roleDrafts[member.membershipId] ?? toNonOwnerRole(member.role)
              const printedName = doctorNames[member.membershipId] ?? ""
              const confirming =
                pendingConfirm?.membershipId === member.membershipId
                  ? pendingConfirm.action
                  : null

              return (
                <div
                  key={member.membershipId}
                  className="space-y-3 rounded-lg border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-medium text-slate-900">
                        {member.name}
                      </p>
                      <p className="text-sm text-slate-600">
                        {roleLabel(locale, member.role)} ·{" "}
                        {staffT(locale, member.active ? "active" : "inactive")}
                      </p>
                    </div>
                  </div>

                  {!isOwnerRow ? (
                    <div className="space-y-3">
                      {member.active ? (
                        <>
                          <div className="flex flex-wrap items-end gap-2">
                            <Select
                              label={staffT(locale, "role")}
                              value={draftRole}
                              options={roleOptions}
                              onChange={(event) => {
                                const next = NON_OWNER_ROLES.find(
                                  (item) => item === event.currentTarget.value,
                                )
                                if (next !== undefined) {
                                  setRoleDrafts((prev) => ({
                                    ...prev,
                                    [member.membershipId]: next,
                                  }))
                                }
                              }}
                            />
                            {draftRole === "doctor" ? (
                              <Input
                                label={staffT(locale, "printedName")}
                                value={printedName}
                                onChange={(event) => {
                                  const val = event.currentTarget.value
                                  setDoctorNames((prev) => ({
                                    ...prev,
                                    [member.membershipId]: val,
                                  }))
                                }}
                              />
                            ) : null}
                            <Button
                              variant="secondary"
                              disabled={staffPatchMutation.isPending}
                              onClick={() => {
                                const patch = buildRolePatch(
                                  draftRole,
                                  printedName,
                                )
                                if (patch === null) {
                                  return
                                }
                                staffPatchMutation.mutate({
                                  membershipId: member.membershipId,
                                  patch,
                                })
                              }}
                            >
                              {staffT(locale, "saveRole")}
                            </Button>
                            <Button
                              variant="secondary"
                              disabled={resetMutation.isPending}
                              onClick={() =>
                                resetMutation.mutate(member.membershipId)
                              }
                            >
                              {staffT(locale, "reset")}
                            </Button>
                            <Button
                              variant="danger"
                              disabled={staffPatchMutation.isPending}
                              onClick={() =>
                                setPendingConfirm({
                                  membershipId: member.membershipId,
                                  action: "deactivate",
                                })
                              }
                            >
                              {staffT(locale, "deactivate")}
                            </Button>
                          </div>
                          {rowNotice?.membershipId === member.membershipId ? (
                            <p role="status" className="text-sm text-amber-800">
                              {rowNotice.message}
                            </p>
                          ) : null}
                        </>
                      ) : (
                        <Button
                          variant="secondary"
                          disabled={staffPatchMutation.isPending}
                          onClick={() =>
                            setPendingConfirm({
                              membershipId: member.membershipId,
                              action: "reactivate",
                            })
                          }
                        >
                          {staffT(locale, "reactivate")}
                        </Button>
                      )}

                      {confirming !== null ? (
                        <div
                          role="alertdialog"
                          className="flex flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 p-3"
                        >
                          <span className="text-sm font-medium text-slate-900">
                            {staffT(
                              locale,
                              confirming === "deactivate"
                                ? "confirmDeactivate"
                                : "confirmReactivate",
                            )}
                          </span>
                          <Button
                            variant="danger"
                            disabled={staffPatchMutation.isPending}
                            onClick={() =>
                              staffPatchMutation.mutate({
                                membershipId: member.membershipId,
                                patch: { action: confirming },
                              })
                            }
                          >
                            {staffT(locale, "confirm")}
                          </Button>
                          <Button
                            variant="secondary"
                            onClick={() => setPendingConfirm(null)}
                          >
                            {staffT(locale, "cancel")}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="space-y-3">
        <h2 className="text-start text-base font-semibold text-slate-900">
          {staffT(locale, "pending")}
        </h2>
        {pendingQuery.isPending ? (
          <p role="status" className="text-sm text-slate-600">
            {translate(locale, "services.loading")}
          </p>
        ) : pendingQuery.error !== null ? (
          <p role="alert" className="text-sm text-red-700">
            {translate(locale, errorKeyFor(pendingQuery.error))}
          </p>
        ) : pendingQuery.data.data.length === 0 ? (
          <p className="text-sm text-slate-600">
            {staffT(locale, "noPending")}
          </p>
        ) : (
          <div className="space-y-2">
            {pendingQuery.data.data.map((inv) => (
              <div
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3"
              >
                <div className="space-y-1">
                  <p dir="ltr" className="text-sm font-medium text-slate-900">
                    {inv.email}
                  </p>
                  <p className="text-sm text-slate-600">
                    {roleLabel(locale, inv.role)} ·{" "}
                    {inv.managed ? `${staffT(locale, "managed")} · ` : ""}
                    {staffT(locale, "expires")}:{" "}
                    <span dir="auto">
                      {formatCairoDateTime(inv.expiresAt, locale)}
                    </span>
                  </p>
                </div>
                <Button
                  variant="danger"
                  disabled={revokeMutation.isPending}
                  onClick={() => setPendingRevokeId(inv.id)}
                >
                  {staffT(locale, "revoke")}
                </Button>
                {pendingRevokeId === inv.id ? (
                  <div
                    role="alertdialog"
                    className="flex w-full flex-wrap items-center gap-2 rounded border border-amber-200 bg-amber-50 p-3"
                  >
                    <span className="text-sm font-medium text-slate-900">
                      {staffT(locale, "confirmRevoke")}
                    </span>
                    <Button
                      variant="danger"
                      disabled={revokeMutation.isPending}
                      onClick={() => revokeMutation.mutate(inv.id)}
                    >
                      {staffT(locale, "confirm")}
                    </Button>
                    <Button
                      variant="secondary"
                      onClick={() => setPendingRevokeId(null)}
                    >
                      {staffT(locale, "cancel")}
                    </Button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
