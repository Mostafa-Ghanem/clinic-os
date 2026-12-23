import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  acceptInviteRequestSchema,
  passwordSchema,
} from "@clinic-os/shared/administration"
import { Button, Input } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query"
import { type FormEvent, useState } from "react"
import {
  type SignInCredentials,
  STAFF_SESSION_QUERY_KEY,
  StaffSignInForm,
  signInStaff,
  signOutStaff,
  useStaffSession,
} from "../../clinic-session.tsx"
import { ApiError, apiRequest } from "../../lib/client.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const accountT = featureTranslator(arMessages, enMessages)
export type AccountKey = keyof typeof arMessages

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

export type FragmentLocation = {
  readonly pathname: string
  readonly search: string
  readonly hash: string
}

export type InviteFragment = {
  readonly clinicId: string
  readonly token: string
}

export type ResetFragment = {
  readonly token: string
}

function defaultLocation(): FragmentLocation | null {
  if (typeof window === "undefined") return null
  return {
    pathname: window.location.pathname,
    search: window.location.search,
    hash: window.location.hash,
  }
}

function defaultReplace(url: string): void {
  if (typeof window !== "undefined") {
    window.history.replaceState(null, "", url)
  }
}

export function parseInviteFragment(hash: string): InviteFragment | null {
  if (!hash.startsWith("#")) return null
  const params = new URLSearchParams(hash.slice(1))
  const clinicId = params.get("clinicId") ?? ""
  const token = params.get("token") ?? ""
  const parsed = acceptInviteRequestSchema.safeParse({ clinicId, token })
  return parsed.success
    ? { clinicId: parsed.data.clinicId, token: parsed.data.token }
    : null
}

export function parseResetFragment(hash: string): ResetFragment | null {
  if (!hash.startsWith("#")) return null
  const params = new URLSearchParams(hash.slice(1))
  const token = params.get("token") ?? ""
  return TOKEN_PATTERN.test(token) ? { token } : null
}

export function consumeFragment<T>(
  parse: (hash: string) => T | null,
  loc: FragmentLocation | null = defaultLocation(),
  replace: (url: string) => void = defaultReplace,
): T | null {
  if (loc === null) return null
  const parsed = parse(loc.hash)
  if (loc.hash !== "") {
    replace(`${loc.pathname}${loc.search}`)
  }
  return parsed
}

export function validateNewPassword(
  nextPassword: string,
  confirmPassword: string,
): AccountKey | null {
  if (!passwordSchema.safeParse(nextPassword).success) {
    return "length"
  }
  if (nextPassword !== confirmPassword) {
    return "mismatch"
  }
  return null
}

export function acceptInvite(body: {
  readonly clinicId: string
  readonly token: string
  readonly name?: string | undefined
  readonly password?: string | undefined
}): Promise<unknown> {
  return apiRequest(
    "/v1/auth/accept-invite",
    { parse: (input) => input },
    { method: "POST", body },
  )
}

export function resetStaffPassword(body: {
  readonly token: string
  readonly newPassword: string
}): Promise<undefined> {
  return apiRequest("/v1/auth/staff-password-reset", null, {
    method: "POST",
    body,
  })
}

export function changeOwnPassword(body: {
  readonly currentPassword: string
  readonly newPassword: string
}): Promise<undefined> {
  return apiRequest("/v1/auth/change-password", null, {
    method: "POST",
    body,
  })
}

export function clearSessionAfterPasswordChange(
  queryClient: QueryClient,
): void {
  queryClient.clear()
  queryClient.setQueryData(STAFF_SESSION_QUERY_KEY, null)
}

function inviteErrorMessage(locale: Locale, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return accountT(locale, "otherAccount")
    if (error.status === 409) return accountT(locale, "existing")
    if (error.status === 410) return accountT(locale, "unavailable")
    return translate(locale, error.messageKey)
  }
  return translate(locale, "errors.internal")
}

function resetErrorMessage(locale: Locale, error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 410) return accountT(locale, "unavailable")
    return translate(locale, error.messageKey)
  }
  return translate(locale, "errors.internal")
}

export type LinkPageProps = {
  readonly locale: Locale
  readonly initialLocation?: FragmentLocation | undefined
  readonly replaceHistory?: ((url: string) => void) | undefined
}

export function AcceptInvitePage({
  locale,
  initialLocation,
  replaceHistory,
}: LinkPageProps) {
  const queryClient = useQueryClient()
  const [invite] = useState(() =>
    consumeFragment(parseInviteFragment, initialLocation, replaceHistory),
  )
  const [showSignIn, setShowSignIn] = useState(false)
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [clientError, setClientError] = useState<AccountKey | null>(null)
  const [accepted, setAccepted] = useState(false)
  // Only a sign-in made here, for this invitation, may accept it. A session that
  // was already open can belong to whoever used this device last.
  const [signedInHere, setSignedInHere] = useState(false)

  const sessionQuery = useStaffSession()
  const t = (key: AccountKey) => accountT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const signIn = useMutation({
    mutationFn: (credentials: SignInCredentials) => signInStaff(credentials),
    onSuccess: () => {
      setShowSignIn(false)
      setSignedInHere(true)
      return queryClient.invalidateQueries({
        queryKey: STAFF_SESSION_QUERY_KEY,
      })
    },
  })

  const signOut = useMutation({
    mutationFn: () => signOutStaff(queryClient),
    onSuccess: () => {
      setSignedInHere(false)
      accept.reset()
    },
  })

  const accept = useMutation({
    mutationFn: (body: {
      readonly clinicId: string
      readonly token: string
      readonly name?: string | undefined
      readonly password?: string | undefined
    }) => acceptInvite(body),
    onSuccess: () => setAccepted(true),
  })

  if (invite === null) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md p-6 text-start"
      >
        <p role="alert">{t("unavailable")}</p>
      </div>
    )
  }

  if (sessionQuery.isPending) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md p-6 text-start"
      >
        <p role="status">{base("services.loading")}</p>
      </div>
    )
  }

  if (accepted) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md space-y-4 p-6 text-start"
      >
        <h1 className="text-xl font-semibold text-slate-900">
          {t("acceptTitle")}
        </h1>
        <p role="status">{t("done")}</p>
        <a className="underline" href="/app">
          {base("app.signIn")}
        </a>
      </div>
    )
  }

  const session = sessionQuery.data ?? null
  const wrongAccount =
    accept.error instanceof ApiError && accept.error.status === 403

  function submitSignedOut(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (invite === null || accept.isPending) return
    const submittedPassword = password
    const submittedConfirm = confirm
    setPassword("")
    setConfirm("")

    const passwordIssue = validateNewPassword(
      submittedPassword,
      submittedConfirm,
    )
    if (passwordIssue !== null) {
      setClientError(passwordIssue)
      return
    }
    const parsed = acceptInviteRequestSchema.safeParse({
      clinicId: invite.clinicId,
      token: invite.token,
      name,
      password: submittedPassword,
    })
    if (!parsed.success) {
      setClientError("name")
      return
    }
    setClientError(null)
    accept.mutate(parsed.data)
  }

  return (
    <div
      dir={direction(locale)}
      lang={locale}
      className="mx-auto max-w-md space-y-6 p-6 text-start"
    >
      <h1 className="text-xl font-semibold text-slate-900">
        {t("acceptTitle")}
      </h1>

      {session !== null && (!signedInHere || wrongAccount) ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-700">
            {session.memberships.length === 0
              ? t("signedInOther")
              : `${t("signedInAs")} ${session.memberships
                  .map((membership) => membership.clinicName)
                  .join(locale === "ar" ? "، " : ", ")}`}
          </p>
          <p className="text-sm text-slate-700">{t("signOutFirst")}</p>
          {accept.isError ? (
            <p role="alert" className="text-sm text-red-700">
              {inviteErrorMessage(locale, accept.error)}
            </p>
          ) : null}
          {signOut.isError ? (
            <p role="alert" className="text-sm text-red-700">
              {base(
                signOut.error instanceof ApiError
                  ? signOut.error.messageKey
                  : "errors.internal",
              )}
            </p>
          ) : null}
          <Button disabled={signOut.isPending} onClick={() => signOut.mutate()}>
            {t("signOutContinue")}
          </Button>
        </div>
      ) : session !== null ? (
        <div className="space-y-4">
          {accept.isError ? (
            <p role="alert" className="text-sm text-red-700">
              {inviteErrorMessage(locale, accept.error)}
            </p>
          ) : null}
          <Button
            disabled={accept.isPending}
            onClick={() =>
              accept.mutate({ clinicId: invite.clinicId, token: invite.token })
            }
          >
            {t("acceptTitle")}
          </Button>
        </div>
      ) : showSignIn ? (
        <div className="space-y-4">
          <StaffSignInForm
            locale={locale}
            busy={signIn.isPending}
            {...(signIn.isError
              ? {
                  statusKey:
                    signIn.error instanceof ApiError
                      ? signIn.error.messageKey
                      : ("errors.internal" as const),
                }
              : {})}
            onSubmit={(credentials) => signIn.mutate(credentials)}
          />
          <Button variant="secondary" onClick={() => setShowSignIn(false)}>
            {base("services.cancel")}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <form onSubmit={submitSignedOut} className="space-y-4">
            <Input
              name="name"
              label={t("name")}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <Input
              type="password"
              dir="ltr"
              name="password"
              autoComplete="new-password"
              label={t("next")}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Input
              type="password"
              dir="ltr"
              name="confirm"
              autoComplete="new-password"
              label={t("confirm")}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
            {clientError !== null ? (
              <p role="alert" className="text-sm text-red-700">
                {clientError === "name"
                  ? base("errors.validation")
                  : t(clientError)}
              </p>
            ) : null}
            {accept.isError ? (
              <p role="alert" className="text-sm text-red-700">
                {inviteErrorMessage(locale, accept.error)}
              </p>
            ) : null}
            <Button type="submit" disabled={accept.isPending}>
              {t("acceptTitle")}
            </Button>
          </form>
          <Button variant="secondary" onClick={() => setShowSignIn(true)}>
            {t("haveAccount")}
          </Button>
        </div>
      )}
    </div>
  )
}

export function StaffResetPage({
  locale,
  initialLocation,
  replaceHistory,
}: LinkPageProps) {
  const queryClient = useQueryClient()
  const [reset] = useState(() =>
    consumeFragment(parseResetFragment, initialLocation, replaceHistory),
  )
  const [nextPassword, setNextPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [clientError, setClientError] = useState<AccountKey | null>(null)
  const [done, setDone] = useState(false)

  const t = (key: AccountKey) => accountT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const mutation = useMutation({
    mutationFn: (body: {
      readonly token: string
      readonly newPassword: string
    }) => resetStaffPassword(body),
    onSuccess: () => {
      clearSessionAfterPasswordChange(queryClient)
      setDone(true)
    },
  })

  if (reset === null) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md p-6 text-start"
      >
        <p role="alert">{t("unavailable")}</p>
      </div>
    )
  }

  if (done) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md space-y-4 p-6 text-start"
      >
        <h1 className="text-xl font-semibold text-slate-900">
          {t("resetTitle")}
        </h1>
        <p role="status">{t("done")}</p>
        <a className="underline" href="/app">
          {base("app.signIn")}
        </a>
      </div>
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (reset === null || mutation.isPending) return
    const submittedNext = nextPassword
    const submittedConfirm = confirm
    setNextPassword("")
    setConfirm("")

    const issue = validateNewPassword(submittedNext, submittedConfirm)
    if (issue !== null) {
      setClientError(issue)
      return
    }
    setClientError(null)
    mutation.mutate({ token: reset.token, newPassword: submittedNext })
  }

  return (
    <div
      dir={direction(locale)}
      lang={locale}
      className="mx-auto max-w-md space-y-6 p-6 text-start"
    >
      <h1 className="text-xl font-semibold text-slate-900">
        {t("resetTitle")}
      </h1>
      <form onSubmit={submit} className="space-y-4">
        <Input
          type="password"
          dir="ltr"
          name="newPassword"
          autoComplete="new-password"
          label={t("next")}
          value={nextPassword}
          onChange={(event) => setNextPassword(event.target.value)}
        />
        <Input
          type="password"
          dir="ltr"
          name="confirm"
          autoComplete="new-password"
          label={t("confirm")}
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {clientError !== null ? (
          <p role="alert" className="text-sm text-red-700">
            {t(clientError)}
          </p>
        ) : null}
        {mutation.isError ? (
          <p role="alert" className="text-sm text-red-700">
            {resetErrorMessage(locale, mutation.error)}
          </p>
        ) : null}
        <Button type="submit" disabled={mutation.isPending}>
          {base("services.save")}
        </Button>
      </form>
    </div>
  )
}

export function OwnPasswordPage({ locale }: { readonly locale: Locale }) {
  const queryClient = useQueryClient()
  const sessionQuery = useStaffSession()
  const [currentPassword, setCurrentPassword] = useState("")
  const [nextPassword, setNextPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [clientError, setClientError] = useState<
    AccountKey | "required" | null
  >(null)
  const [done, setDone] = useState(false)

  const t = (key: AccountKey) => accountT(locale, key)
  const base = (key: TranslationKey) => translate(locale, key)

  const mutation = useMutation({
    mutationFn: (body: {
      readonly currentPassword: string
      readonly newPassword: string
    }) => changeOwnPassword(body),
    onSuccess: () => {
      clearSessionAfterPasswordChange(queryClient)
      setDone(true)
    },
  })

  if (sessionQuery.isPending) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md p-6 text-start"
      >
        <p role="status">{base("services.loading")}</p>
      </div>
    )
  }

  if (done) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md space-y-4 p-6 text-start"
      >
        <h1 className="text-xl font-semibold text-slate-900">
          {t("changeTitle")}
        </h1>
        <p role="status">{t("done")}</p>
        <a className="underline" href="/app">
          {base("app.signIn")}
        </a>
      </div>
    )
  }

  if ((sessionQuery.data ?? null) === null) {
    return (
      <div
        dir={direction(locale)}
        lang={locale}
        className="mx-auto max-w-md space-y-4 p-6 text-start"
      >
        <p role="alert">{base("errors.unauthenticated")}</p>
        <a className="underline" href="/app">
          {base("app.signIn")}
        </a>
      </div>
    )
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mutation.isPending) return
    const submittedCurrent = currentPassword
    const submittedNext = nextPassword
    const submittedConfirm = confirm
    setCurrentPassword("")
    setNextPassword("")
    setConfirm("")

    if (submittedCurrent.length === 0) {
      setClientError("required")
      return
    }
    const issue = validateNewPassword(submittedNext, submittedConfirm)
    if (issue !== null) {
      setClientError(issue)
      return
    }
    setClientError(null)
    mutation.mutate({
      currentPassword: submittedCurrent,
      newPassword: submittedNext,
    })
  }

  return (
    <div
      dir={direction(locale)}
      lang={locale}
      className="mx-auto max-w-md space-y-6 p-6 text-start"
    >
      <h1 className="text-xl font-semibold text-slate-900">
        {t("changeTitle")}
      </h1>
      <form onSubmit={submit} className="space-y-4">
        <Input
          type="password"
          dir="ltr"
          name="currentPassword"
          autoComplete="current-password"
          label={t("current")}
          value={currentPassword}
          onChange={(event) => setCurrentPassword(event.target.value)}
        />
        <Input
          type="password"
          dir="ltr"
          name="newPassword"
          autoComplete="new-password"
          label={t("next")}
          value={nextPassword}
          onChange={(event) => setNextPassword(event.target.value)}
        />
        <Input
          type="password"
          dir="ltr"
          name="confirm"
          autoComplete="new-password"
          label={t("confirm")}
          value={confirm}
          onChange={(event) => setConfirm(event.target.value)}
        />
        {clientError !== null ? (
          <p role="alert" className="text-sm text-red-700">
            {clientError === "required"
              ? base("errors.validation")
              : t(clientError)}
          </p>
        ) : null}
        {mutation.isError ? (
          <p role="alert" className="text-sm text-red-700">
            {base(
              mutation.error instanceof ApiError
                ? mutation.error.messageKey
                : "errors.internal",
            )}
          </p>
        ) : null}
        <Button type="submit" disabled={mutation.isPending}>
          {base("services.save")}
        </Button>
      </form>
    </div>
  )
}
