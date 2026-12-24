import type { Locale } from "@clinic-os/i18n"
import { direction, featureTranslator } from "@clinic-os/i18n"
import { bloodGroupSchema } from "@clinic-os/shared/patients"
import {
  type PrevisitAnswers,
  patientLinkTokenSchema,
  previsitAnswersSchema,
  previsitViewSchema,
} from "@clinic-os/shared/previsit"
import { Choice } from "@clinic-os/ui/choice"
import { Button, Input, Select, TextArea } from "@clinic-os/ui/controls"
import { useQuery } from "@tanstack/react-query"
import type { FormEvent } from "react"
import { useEffect, useRef, useState } from "react"
import { LocalDate } from "../../lib/text.tsx"
import { normalizeMobile } from "../patients/form.tsx"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }
import {
  type LinkFailure,
  linkFailure,
  postLink,
  takeLinkToken,
} from "./link.ts"

const t = featureTranslator(ar, en)

export const EMPTY_ANSWERS = {
  fullName: "",
  sex: "",
  birthDate: "",
  address: "",
  bloodGroup: "",
  contactName: "",
  contactPhone: "",
  complaint: "",
  allergies: "",
  chronicConditions: "",
  medications: "",
}
export type Draft = typeof EMPTY_ANSWERS
export type FieldError = "complaint" | "contact" | keyof Draft

// Empty boxes are left out: only what the patient wrote is sent.
export function buildAnswers(
  draft: Draft,
):
  | { readonly ok: true; readonly answers: PrevisitAnswers }
  | { readonly ok: false; readonly field: FieldError } {
  const written = <K extends keyof Draft>(key: K) => {
    const value = draft[key].trim()
    return value === "" ? {} : { [key]: value }
  }
  const name = draft.contactName.trim()
  const phone = draft.contactPhone.trim()
  if (draft.complaint.trim() === "") return { ok: false, field: "complaint" }
  const phoneE164 = normalizeMobile(phone)
  if ((name !== "" || phone !== "") && (name === "" || !phoneE164))
    return { ok: false, field: "contact" }
  const parsed = previsitAnswersSchema.safeParse({
    details: {
      ...written("fullName"),
      ...written("sex"),
      ...written("birthDate"),
      ...written("address"),
      ...written("bloodGroup"),
      ...(name === "" ? {} : { emergencyContact: { name, phoneE164 } }),
    },
    medical: {
      complaint: draft.complaint,
      ...written("allergies"),
      ...written("chronicConditions"),
      ...written("medications"),
    },
  })
  if (parsed.success) return { ok: true, answers: parsed.data }
  const path = String(parsed.error.issues[0]?.path[1] ?? "complaint")
  return {
    ok: false,
    field: path === "emergencyContact" ? "contact" : (path as keyof Draft),
  }
}

const CARD = "flex flex-col gap-4 rounded-xl border border-line bg-surface p-4"

export function PrevisitFormPage({
  locale,
  linkToken,
}: {
  readonly locale: Locale
  // Tests pass the token; a browser reads it from the address once.
  readonly linkToken?: string | null | undefined
}) {
  const [token] = useState(() =>
    linkToken === undefined ? takeLinkToken(patientLinkTokenSchema) : linkToken,
  )
  const view = useQuery({
    queryKey: ["public-previsit", token],
    queryFn: () =>
      postLink("/v1/public/previsit/view", previsitViewSchema, { token }),
    enabled: token !== null,
    retry: false,
    // The answer does not change, and a refetch spends the public rate limit.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  })
  const [draft, setDraft] = useState<Draft>(EMPTY_ANSWERS)
  const [error, setError] = useState<FieldError | null>(null)
  const [failure, setFailure] = useState<LinkFailure | null>(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const notice = useRef<HTMLParagraphElement>(null)
  const done = useRef<HTMLParagraphElement>(null)
  const dirty = !sent && Object.values(draft).some((value) => value !== "")

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  useEffect(() => {
    if (error)
      form.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus()
  }, [error])
  useEffect(() => {
    if (failure) notice.current?.focus()
  }, [failure])
  useEffect(() => {
    if (sent) done.current?.focus()
  }, [sent])

  const set = (key: keyof Draft) => (value: string) => {
    setDraft((current) => ({ ...current, [key]: value }))
    setError(null)
  }
  const text = (key: keyof Draft) => ({
    label: t(locale, key as keyof typeof ar),
    value: draft[key],
    onChange: (event: { target: { value: string } }) =>
      set(key)(event.target.value),
  })
  const fieldError = (field: FieldError) =>
    error === field
      ? t(
          locale,
          field === "complaint"
            ? "needComplaint"
            : field === "contact"
              ? "badContact"
              : "badField",
        )
      : undefined

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const built = buildAnswers(draft)
    if (!built.ok) {
      setError(built.field)
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      await postLink(
        "/v1/public/previsit",
        { parse: (input) => input },
        { token, answers: built.answers },
      )
      setSent(true)
    } catch (caught: unknown) {
      setFailure(linkFailure(caught))
    } finally {
      setBusy(false)
    }
  }

  const viewFailure =
    token === null ? "invalid" : view.isError ? linkFailure(view.error) : null

  return (
    <section
      lang={locale}
      dir={direction(locale)}
      className="mx-auto w-full max-w-xl space-y-4 text-start"
    >
      <h1 className="text-2xl">{t(locale, "title")}</h1>
      {viewFailure !== null ? (
        <div className={CARD}>
          <p role="alert">{t(locale, viewFailure)}</p>
          {viewFailure === "invalid" ? null : (
            <Button onClick={() => void view.refetch()}>
              {t(locale, "retry")}
            </Button>
          )}
        </div>
      ) : view.data === undefined ? (
        <p role="status">{t(locale, "loading")}</p>
      ) : sent ? (
        <div className="rounded-xl bg-ok-soft p-4 text-ok">
          <p ref={done} tabIndex={-1} className="text-lg font-semibold">
            {t(locale, "sent")}
          </p>
          <p>{t(locale, "sentHint")}</p>
        </div>
      ) : (
        <>
          <div className="space-y-1">
            <p className="text-lg font-semibold">{view.data.clinicName}</p>
            <p>
              {t(locale, "appointment")}:{" "}
              <LocalDate
                locale={locale}
                value={view.data.appointmentStartsAt}
                format="dateTime"
              />
            </p>
            <p className="text-muted">{t(locale, "reader")}</p>
          </div>
          <p className="rounded-lg bg-warn-soft px-4 py-3 text-warn">
            {t(locale, "emergency")}
          </p>
          <form
            ref={form}
            noValidate
            onSubmit={(event) => void submit(event)}
            className="flex flex-col gap-4"
          >
            <fieldset disabled={busy} className={`m-0 ${CARD}`}>
              <legend className="sr-only">{t(locale, "details")}</legend>
              <h2 className="text-xl font-semibold">{t(locale, "details")}</h2>
              <p className="text-muted">{t(locale, "detailsHint")}</p>
              <Input
                {...text("fullName")}
                autoComplete="name"
                maxLength={160}
                error={fieldError("fullName")}
              />
              <Choice
                legend={t(locale, "sex")}
                value={draft.sex}
                options={(["female", "male"] as const).map((value) => ({
                  value,
                  label: t(locale, value),
                }))}
                onChange={set("sex")}
              />
              <Input
                {...text("birthDate")}
                type="date"
                dir="ltr"
                error={fieldError("birthDate")}
              />
              <Input
                {...text("address")}
                maxLength={300}
                error={fieldError("address")}
              />
              <Select
                {...text("bloodGroup")}
                chooseLabel={t(locale, "choose")}
                options={bloodGroupSchema.options.map((value) => ({
                  value,
                  label: value,
                }))}
              />
              <Input
                {...text("contactName")}
                maxLength={160}
                error={fieldError("contact")}
              />
              <Input
                {...text("contactPhone")}
                type="tel"
                inputMode="tel"
                dir="ltr"
                aria-invalid={error === "contact"}
              />
            </fieldset>
            <fieldset disabled={busy} className={`m-0 ${CARD}`}>
              <legend className="sr-only">{t(locale, "health")}</legend>
              <h2 className="text-xl font-semibold">{t(locale, "health")}</h2>
              <TextArea
                {...text("complaint")}
                required
                maxLength={2000}
                error={fieldError("complaint")}
              />
              <TextArea {...text("allergies")} maxLength={2000} />
              <TextArea {...text("chronicConditions")} maxLength={2000} />
              <TextArea {...text("medications")} maxLength={2000} />
            </fieldset>
            {failure !== null ? (
              <p
                ref={notice}
                role="alert"
                tabIndex={-1}
                className="rounded-lg bg-danger-soft px-4 py-3 text-danger"
              >
                {t(locale, failure)}
              </p>
            ) : null}
            <p className="text-sm text-muted">{t(locale, "reload")}</p>
            <Button type="submit" size="big" className="w-full" disabled={busy}>
              {busy ? t(locale, "sending") : t(locale, "send")}
            </Button>
          </form>
        </>
      )}
    </section>
  )
}
