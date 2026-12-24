import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import { publicClinicSlugSchema } from "@clinic-os/shared/booking"
import { Button, Input } from "@clinic-os/ui/controls"
import type { FormEvent } from "react"
import { useEffect, useRef, useState } from "react"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)

export type OwnerDraft = {
  readonly name: string
  readonly email: string
  readonly password: string
  readonly clinicName: string
  readonly clinicSlug: string
}

export type RegisterFailure = "refused" | "taken" | "rateLimited" | "failed"

// Only Latin names give a suggestion: Arabic letters have no agreed spelling.
export function suggestSlug(clinicName: string): string {
  if (!/^[\x20-\x7e]*$/.test(clinicName)) return ""
  return clinicName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "")
}

export function validOwnerDraft(draft: OwnerDraft, code: string): boolean {
  const length = (text: string) => text.trim().length
  return (
    code !== "" &&
    length(draft.name) > 0 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim()) &&
    draft.password.length >= 12 &&
    draft.password.length <= 128 &&
    length(draft.clinicName) > 0 &&
    publicClinicSlugSchema.safeParse(draft.clinicSlug).success
  )
}

// The setup code travels only in its header: never in the address or storage.
export async function registerOwner(
  draft: OwnerDraft,
  code: string,
): Promise<RegisterFailure | null> {
  try {
    const response = await fetch("/v1/auth/register-owner", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        "x-clinic-bootstrap": code,
      },
      body: JSON.stringify(draft),
    })
    if (response.ok) return null
    if (response.status === 403) return "refused"
    if (response.status === 409) return "taken"
    if (response.status === 429) return "rateLimited"
    return "failed"
  } catch {
    return "failed"
  }
}

const EMPTY: OwnerDraft = {
  name: "",
  email: "",
  password: "",
  clinicName: "",
  clinicSlug: "",
}

export function RegisterOwnerPage({
  locale,
  onDone = () => window.location.assign("/app"),
}: {
  readonly locale: Locale
  readonly onDone?: (() => void) | undefined
}) {
  const [draft, setDraft] = useState<OwnerDraft>(EMPTY)
  const [code, setCode] = useState("")
  // Once typed by hand, the short name is no longer suggested over.
  const [ownSlug, setOwnSlug] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<RegisterFailure | "invalid" | null>(null)
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])
  const update = (patch: Partial<OwnerDraft>) =>
    setDraft((value) => ({ ...value, ...patch }))

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (!validOwnerDraft(draft, code)) {
      setError("invalid")
      return
    }
    setBusy(true)
    setError(null)
    const failure = await registerOwner(draft, code)
    // Neither secret outlives the attempt.
    setCode("")
    update({ password: "" })
    setBusy(false)
    if (failure === null) onDone()
    else setError(failure)
  }

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="mx-auto w-full max-w-lg space-y-4 text-start"
    >
      <h1 className="text-2xl">{t(locale, "title")}</h1>
      <p className="text-muted">{t(locale, "intro")}</p>
      <form
        noValidate
        onSubmit={(event) => void submit(event)}
        className="space-y-4 rounded-xl border border-line bg-surface p-4"
      >
        <Input
          type="password"
          dir="ltr"
          autoComplete="off"
          label={t(locale, "code")}
          value={code}
          onChange={(event) => setCode(event.target.value.trim())}
          required
        />
        <Input
          label={t(locale, "name")}
          autoComplete="name"
          value={draft.name}
          onChange={(event) => update({ name: event.target.value })}
          required
        />
        <Input
          type="email"
          dir="ltr"
          autoComplete="email"
          label={t(locale, "email")}
          value={draft.email}
          onChange={(event) => update({ email: event.target.value })}
          required
        />
        <div>
          <Input
            type="password"
            dir="ltr"
            autoComplete="new-password"
            label={t(locale, "password")}
            aria-describedby="password-hint"
            value={draft.password}
            onChange={(event) => update({ password: event.target.value })}
            required
          />
          <p id="password-hint" className="mt-1 text-sm text-muted">
            {t(locale, "passwordHint")}
          </p>
        </div>
        <Input
          label={t(locale, "clinicName")}
          autoComplete="organization"
          value={draft.clinicName}
          onChange={(event) => {
            const clinicName = event.target.value
            update(
              ownSlug
                ? { clinicName }
                : { clinicName, clinicSlug: suggestSlug(clinicName) },
            )
          }}
          required
        />
        <div>
          <Input
            dir="ltr"
            autoComplete="off"
            autoCapitalize="none"
            label={t(locale, "slug")}
            aria-describedby="slug-hint"
            value={draft.clinicSlug}
            onChange={(event) => {
              setOwnSlug(true)
              update({ clinicSlug: event.target.value.toLowerCase() })
            }}
            required
          />
          <p id="slug-hint" className="mt-1 text-sm text-muted">
            {t(locale, "slugHint")}
          </p>
        </div>
        {draft.clinicSlug ? (
          <p className="break-all">
            {t(locale, "bookingAddress")}:{" "}
            <bdi dir="ltr" className="font-semibold">
              {typeof window === "undefined" ? "" : window.location.origin}
              /book/{draft.clinicSlug}
            </bdi>
          </p>
        ) : null}
        {error ? (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="rounded-lg bg-danger-soft px-4 py-3 text-danger"
          >
            <p>{t(locale, error)}</p>
            {error === "invalid" ? null : <p>{t(locale, "again")}</p>}
          </div>
        ) : null}
        <Button type="submit" size="big" className="w-full" disabled={busy}>
          {busy ? t(locale, "sending") : t(locale, "submit")}
        </Button>
      </form>
    </section>
  )
}
