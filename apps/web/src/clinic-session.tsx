import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { translate } from "@clinic-os/i18n"
import type { QueryClient } from "@tanstack/react-query"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { FormEvent, ReactNode } from "react"
import { useRef, useState } from "react"
import { ApiError, apiRequest } from "./lib/client.ts"

export const STAFF_SESSION_QUERY_KEY = ["staff-session"] as const
const UUID_V7 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ROLES = [
  "owner",
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const
const CONTROL =
  "min-h-11 w-full min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
const SIGN_IN_FIELDS = [
  ["email", "email", "username", "app.email"],
  ["password", "password", "current-password", "app.password"],
] as const

export type StaffRole = (typeof ROLES)[number]
export type StaffMembership = {
  clinicId: string
  clinicName: string
  role: StaffRole
}
export type StaffSession = {
  userId: string
  clinicIds: string[]
  memberships: StaffMembership[]
}
export type SignInCredentials = { email: string; password: string }

type FormProps = {
  locale: Locale
  busy: boolean
  statusKey?: TranslationKey
  onSubmit: (credentials: SignInCredentials) => void
}
type ClinicSessionProps = {
  locale: Locale
  renderSelectedClinic?: (membership: StaffMembership) => ReactNode
  // Print pages render only the selected clinic's content, with no picker,
  // sign-out or header, so the printed sheet carries no app chrome.
  printView?: boolean
}

function invalidResponse(): never {
  throw new TypeError("Invalid auth response")
}

function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    return invalidResponse()
  return value as Record<string, unknown>
}

function isId(value: unknown): value is string {
  return typeof value === "string" && UUID_V7.test(value)
}

function isRole(value: unknown): value is StaffRole {
  return typeof value === "string" && ROLES.includes(value as StaffRole)
}

function parseMembership(value: unknown): StaffMembership {
  const item = record(value, ["clinicId", "clinicName", "role"])
  if (
    !isId(item.clinicId) ||
    typeof item.clinicName !== "string" ||
    item.clinicName.trim() === "" ||
    !isRole(item.role)
  )
    return invalidResponse()
  return {
    clinicId: item.clinicId,
    clinicName: item.clinicName,
    role: item.role,
  }
}

function parseSession(input: unknown): StaffSession {
  const data = record(record(input, ["data"]).data, [
    "userId",
    "clinicIds",
    "memberships",
  ])
  if (
    !isId(data.userId) ||
    !Array.isArray(data.clinicIds) ||
    !Array.isArray(data.memberships)
  )
    return invalidResponse()
  const clinicIds = data.clinicIds.map((value: unknown) => {
    if (!isId(value)) return invalidResponse()
    return value
  })
  const memberships = data.memberships.map(parseMembership)
  if (
    clinicIds.length !== memberships.length ||
    clinicIds.some(
      (id, index) =>
        id !== memberships[index]?.clinicId ||
        (index > 0 && id <= (clinicIds[index - 1] ?? "")),
    )
  )
    return invalidResponse()
  return { userId: data.userId, clinicIds, memberships }
}

function parseSignIn(input: unknown): { userId: string } {
  const userId = record(record(input, ["data"]).data, ["userId"]).userId
  return isId(userId) ? { userId } : invalidResponse()
}

export async function getStaffSession(): Promise<StaffSession | null> {
  try {
    return await apiRequest("/v1/auth/session", { parse: parseSession })
  } catch (error: unknown) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

export function signInStaff(credentials: SignInCredentials) {
  return apiRequest(
    "/v1/auth/sign-in",
    { parse: parseSignIn },
    { method: "POST", body: credentials },
  )
}

export async function signOutStaff(queryClient: QueryClient): Promise<void> {
  await apiRequest("/v1/auth/sign-out", null, { method: "POST" })
  queryClient.clear()
  queryClient.setQueryData<StaffSession | null>(STAFF_SESSION_QUERY_KEY, null)
}

export function restoreSessionAfterClinicSwitch(
  queryClient: QueryClient,
  session: StaffSession,
): void {
  queryClient.clear()
  queryClient.setQueryData(STAFF_SESSION_QUERY_KEY, session)
}

export function useStaffSession() {
  return useQuery({
    queryKey: STAFF_SESSION_QUERY_KEY,
    queryFn: getStaffSession,
    retry: false,
  })
}

function messageKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

export function StaffSignInForm({
  locale,
  busy,
  statusKey,
  onSubmit,
}: FormProps) {
  const [credentials, setCredentials] = useState<SignInCredentials>({
    email: "",
    password: "",
  })
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const submitted = { ...credentials, email: credentials.email.trim() }
    setCredentials({ email: "", password: "" })
    onSubmit(submitted)
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      {statusKey && (
        <p role="status" aria-live="polite">
          {translate(locale, statusKey)}
        </p>
      )}
      {SIGN_IN_FIELDS.map(([name, type, autoComplete, labelKey]) => (
        <label className="grid gap-1" key={name}>
          {translate(locale, labelKey)}
          <input
            className={CONTROL}
            type={type}
            autoComplete={autoComplete}
            required
            value={credentials[name]}
            disabled={busy}
            onChange={(event) =>
              setCredentials({
                ...credentials,
                [name]: event.currentTarget.value,
              })
            }
          />
        </label>
      ))}
      <button className={CONTROL} type="submit" disabled={busy}>
        {translate(locale, "app.signIn")}
      </button>
    </form>
  )
}

export function ClinicSession({
  locale,
  renderSelectedClinic,
  printView = false,
}: ClinicSessionProps) {
  const queryClient = useQueryClient()
  const sessionQuery = useStaffSession()
  const [selectedClinicId, setSelectedClinicId] = useState<string | null>(null)
  const credentials = useRef<SignInCredentials | null>(null)
  const signIn = useMutation({
    mutationFn: async () => {
      const value = credentials.current
      credentials.current = null
      if (value === null) throw new Error("Missing sign-in credentials")
      await signInStaff(value)
    },
    onSuccess: () => {
      setSelectedClinicId(null)
      return queryClient.invalidateQueries({
        queryKey: STAFF_SESSION_QUERY_KEY,
      })
    },
  })
  const signOut = useMutation({
    mutationFn: () => signOutStaff(queryClient),
    onSuccess: () => setSelectedClinicId(null),
  })
  const submitCredentials = (value: SignInCredentials) => {
    credentials.current = value
    signIn.mutate()
  }
  const busy = sessionQuery.isFetching || signIn.isPending
  const statusKey = signIn.isError
    ? messageKey(signIn.error)
    : sessionQuery.isError
      ? messageKey(sessionQuery.error)
      : busy
        ? "services.loading"
        : undefined

  if (sessionQuery.data === undefined || sessionQuery.data === null) {
    return (
      <StaffSignInForm
        locale={locale}
        busy={busy}
        {...(statusKey === undefined ? {} : { statusKey })}
        onSubmit={submitCredentials}
      />
    )
  }

  const session = sessionQuery.data
  const selected =
    (session.memberships.length === 1
      ? session.memberships[0]
      : session.memberships.find(
          (membership) => membership.clinicId === selectedClinicId,
        )) ?? null
  if (printView && selected !== null) {
    return <>{renderSelectedClinic?.(selected)}</>
  }
  const selectedIndex =
    selected === null ? "" : String(session.memberships.indexOf(selected))
  return (
    <section className="grid gap-4">
      <header>
        <p aria-live="polite">
          {selected?.clinicName ?? translate(locale, "app.chooseClinic")}
        </p>
      </header>
      <div className="grid gap-1">
        <label htmlFor="staff-clinic">
          {translate(locale, "app.chooseClinic")}
        </label>
        <select
          className={CONTROL}
          id="staff-clinic"
          value={selectedIndex}
          disabled={session.memberships.length <= 1 || signOut.isPending}
          onChange={(event) => {
            const value = event.currentTarget.value
            const next =
              value === "" ? null : (session.memberships[Number(value)] ?? null)
            if (next?.clinicId !== selected?.clinicId) {
              restoreSessionAfterClinicSwitch(queryClient, session)
              setSelectedClinicId(next?.clinicId ?? null)
            }
          }}
        >
          <option value="">{translate(locale, "app.chooseClinic")}</option>
          {session.memberships.map((membership, index) => (
            <option key={membership.clinicId} value={String(index)}>
              {membership.clinicName}
            </option>
          ))}
        </select>
      </div>
      {session.memberships.length === 0 && (
        <p role="status">{translate(locale, "errors.forbidden")}</p>
      )}
      {signOut.isError && (
        <p role="status" aria-live="polite">
          {translate(locale, messageKey(signOut.error))}
        </p>
      )}
      {signOut.isPending && (
        <p role="status" aria-live="polite">
          {translate(locale, "services.loading")}
        </p>
      )}
      <button
        className={CONTROL}
        type="button"
        disabled={signOut.isPending}
        onClick={() => signOut.mutate()}
      >
        {translate(locale, "app.signOut")}
      </button>
      {selected === null ? null : renderSelectedClinic?.(selected)}
    </section>
  )
}
