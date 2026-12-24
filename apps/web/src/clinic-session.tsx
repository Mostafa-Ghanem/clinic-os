import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { translate } from "@clinic-os/i18n"
import { Button, Input } from "@clinic-os/ui/controls"
import { ErrorState, Loading } from "@clinic-os/ui/states"
import type { QueryClient } from "@tanstack/react-query"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import type { FormEvent, ReactNode } from "react"
import { useContext, useEffect, useRef, useState } from "react"
import {
  chooseClinic,
  selectedMembership,
  useChosenClinic,
} from "./clinic-choice.ts"
import { ApiError, apiRequest } from "./lib/client.ts"
import { clinicInPath, NavigationContext } from "./navigation.ts"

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
  // Print pages have no frame, so the printed sheet carries no app chrome.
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
  chooseClinic(null)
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

// The server answers a wrong password as "not signed in".
export function signInErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError && error.status === 401
    ? "session.wrong"
    : messageKey(error)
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
    // The email stays, so a wrong password costs one field, not two.
    setCredentials({ ...credentials, password: "" })
    onSubmit(submitted)
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      {statusKey === undefined ? null : statusKey === "services.loading" ? (
        <p role="status" className="text-muted">
          {translate(locale, statusKey)}
        </p>
      ) : (
        <p
          role="alert"
          className="rounded-lg bg-danger-soft px-3.5 py-2.5 text-danger"
        >
          {translate(locale, statusKey)}
        </p>
      )}
      {SIGN_IN_FIELDS.map(([name, type, autoComplete, labelKey]) => (
        <Input
          key={name}
          name={name}
          label={translate(locale, labelKey)}
          type={type}
          dir="ltr"
          autoComplete={autoComplete}
          required
          value={credentials[name]}
          readOnly={busy}
          onChange={(event) =>
            setCredentials({
              ...credentials,
              [name]: event.currentTarget.value,
            })
          }
        />
      ))}
      <Button type="submit" size="big" disabled={busy}>
        {translate(locale, "app.signIn")}
      </Button>
    </form>
  )
}

// A page of its own while there is no clinic to show: the frame narrows to it.
function Gate({
  title,
  children,
}: {
  readonly title: string
  readonly children: ReactNode
}) {
  return (
    <section data-gate="" className="grid gap-5 text-start">
      <h1 className="text-2xl">{title}</h1>
      {children}
    </section>
  )
}

export function ClinicSession({
  locale,
  renderSelectedClinic,
  printView = false,
}: ClinicSessionProps) {
  const queryClient = useQueryClient()
  const sessionQuery = useStaffSession()
  const { pathname } = useContext(NavigationContext)
  const chosen = useChosenClinic()
  const credentials = useRef<SignInCredentials | null>(null)
  const signIn = useMutation({
    mutationFn: async () => {
      const value = credentials.current
      credentials.current = null
      if (value === null) throw new Error("Missing sign-in credentials")
      await signInStaff(value)
    },
    onSuccess: () => {
      chooseClinic(null)
      return queryClient.invalidateQueries({
        queryKey: STAFF_SESSION_QUERY_KEY,
      })
    },
  })
  const session = sessionQuery.data ?? null
  const selected =
    session === null ? null : selectedMembership(session, pathname, chosen)
  const selectedId = selected?.clinicId ?? null
  // A link to one clinic's page also decides the clinic of the next page.
  useEffect(() => {
    if (selectedId !== null) chooseClinic(selectedId)
  }, [selectedId])

  if (sessionQuery.data === undefined) {
    return sessionQuery.isError && !sessionQuery.isFetching ? (
      <ErrorState
        title={translate(locale, "session.failed")}
        detail={translate(locale, messageKey(sessionQuery.error))}
        retryLabel={translate(locale, "session.retry")}
        onRetry={() => void sessionQuery.refetch()}
      />
    ) : (
      <Loading label={translate(locale, "services.loading")} />
    )
  }

  if (session === null) {
    const busy = sessionQuery.isFetching || signIn.isPending
    const statusKey = signIn.isError
      ? signInErrorKey(signIn.error)
      : busy
        ? "services.loading"
        : undefined
    return (
      <Gate title={translate(locale, "app.signIn")}>
        <StaffSignInForm
          locale={locale}
          busy={busy}
          {...(statusKey === undefined ? {} : { statusKey })}
          onSubmit={(value) => {
            credentials.current = value
            signIn.mutate()
          }}
        />
      </Gate>
    )
  }

  if (session.memberships.length === 0) {
    return <p role="status">{translate(locale, "session.noClinic")}</p>
  }

  // Print views say this themselves, without a way into the app.
  const wanted = clinicInPath(pathname)
  if (!printView && wanted !== null && wanted !== selectedId) {
    return (
      <div role="alert" className="space-y-3 text-start">
        <p>{translate(locale, "session.otherClinic")}</p>
        <a
          className="inline-flex min-h-11 items-center font-semibold underline"
          href="/app"
        >
          {translate(locale, "session.home")}
        </a>
      </div>
    )
  }

  if (selected === null) {
    return (
      <Gate title={translate(locale, "app.chooseClinic")}>
        <ul className="grid gap-3">
          {session.memberships.map((membership) => (
            <li key={membership.clinicId} className="grid">
              <Button
                variant="secondary"
                size="big"
                className="justify-between"
                onClick={() => {
                  restoreSessionAfterClinicSwitch(queryClient, session)
                  chooseClinic(membership.clinicId)
                }}
              >
                {membership.clinicName}
                <span className="text-sm font-normal text-muted">
                  {translate(locale, `roles.${membership.role}`)}
                </span>
              </Button>
            </li>
          ))}
        </ul>
      </Gate>
    )
  }

  return <>{renderSelectedClinic?.(selected)}</>
}
