import type { Locale } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import type { Appointment } from "@clinic-os/shared/appointments"
import type { PrevisitLink } from "@clinic-os/shared/previsit"
import { Button } from "@clinic-os/ui/controls"
import { Dialog } from "@clinic-os/ui/overlays"
import { useState } from "react"
import { ApiError } from "../../lib/client.ts"
import { LocalDate } from "../../lib/text.tsx"
import { issuePrevisitLink } from "./api.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const previsitT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

export function previsitUrl(origin: string, token: string): string {
  return `${origin}/previsit#${token}`
}

// The link lives only in this component: closing the dialog forgets it.
export function PrevisitLinkDialog({
  locale,
  clinicId,
  appointment,
  onClose,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointment: Appointment
  readonly onClose: () => void
}) {
  const t = (key: Key) => previsitT(locale, key)
  const [link, setLink] = useState<PrevisitLink | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState<boolean | null>(null)

  async function create() {
    setPending(true)
    setError(null)
    try {
      setLink(await issuePrevisitLink(clinicId, appointment.id))
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 409) {
        setError(t("cannotIssue"))
      } else {
        setError(
          translate(
            locale,
            failure instanceof ApiError
              ? failure.messageKey
              : "errors.internal",
          ),
        )
      }
    } finally {
      setPending(false)
    }
  }

  const url =
    link === null ? "" : previsitUrl(window.location.origin, link.token)

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t("linkTitle")}
      description={appointment.patientName}
      closeLabel={translate(locale, "ui.close")}
    >
      <div className="space-y-3">
        <p className="rounded-lg bg-warn-soft px-4 py-2 text-warn">
          {t("replaces")}
        </p>
        {link === null ? (
          <Button size="big" disabled={pending} onClick={() => void create()}>
            {t("create")}
          </Button>
        ) : (
          <>
            <p
              dir="ltr"
              className="rounded-lg bg-sunken px-3 py-2 text-sm break-all select-all"
            >
              {url}
            </p>
            <p>
              {t("endsAt")}{" "}
              <LocalDate
                locale={locale}
                value={link.expiresAt}
                format="dateTime"
              />
            </p>
            <Button size="big" onClick={() => void copy()}>
              {t("copy")}
            </Button>
            <p role="status">
              {copied === null ? "" : t(copied ? "copied" : "copyFailed")}
            </p>
          </>
        )}
        {error === null ? null : (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
