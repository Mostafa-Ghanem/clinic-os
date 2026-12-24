import type { Locale } from "@clinic-os/i18n"
import { featureTranslator } from "@clinic-os/i18n"
import type { ReactNode } from "react"
import { formatEgp } from "../../lib/client.ts"
import { Code } from "../../lib/text.tsx"
import { attachmentContentPath } from "../patients/attachments.tsx"
import { consentPrintHref } from "../patients/consents.tsx"
import { type PatientShell, patientSectionHref } from "../patients/file.tsx"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }
import type { HistoryEntry } from "./sources.ts"

const historyT = featureTranslator(arMessages, enMessages)
type Key = keyof typeof arMessages

const LINK = "inline-flex min-h-11 items-center font-semibold underline"

function drugName(
  locale: Locale,
  item: Extract<
    HistoryEntry,
    { kind: "prescriptions" }
  >["prescription"]["items"][number],
): string {
  const [first, second] =
    locale === "ar"
      ? [item.drugLabel?.nameAr, item.drugLabel?.nameEn]
      : [item.drugLabel?.nameEn, item.drugLabel?.nameAr]
  return item.freeText ?? first ?? second ?? ""
}

export function entryTitle(locale: Locale, entry: HistoryEntry): string {
  const t = (key: Key) => historyT(locale, key)
  switch (entry.kind) {
    case "visits": {
      const complaint =
        entry.visit.view === "full" ? entry.visit.complaint : null
      return complaint ?? `${t("visitBy")} ${entry.visit.providerName}`
    }
    case "prescriptions":
      return entry.prescription.items
        .map((item) => drugName(locale, item))
        .join(locale === "ar" ? "، " : ", ")
    case "files":
      return t(entry.file.kind)
    case "consents":
      return `${t("one_consents")} ${entry.consent.signedBy}`
    case "payments":
      return `${formatEgp(entry.payment.amountPiastres, locale)} · ${t(entry.payment.method)}`
  }
}

function Rows({ rows }: { readonly rows: readonly [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="min-w-0 whitespace-pre-line break-words">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

export function EntryDetail({
  locale,
  shell,
  clinicId,
  patientId,
  entry,
}: {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly entry: HistoryEntry
}) {
  const t = (key: Key) => historyT(locale, key)
  const visitHref = (visitId: string, suffix = "") =>
    patientSectionHref(
      shell,
      patientId,
      `/visits/${encodeURIComponent(visitId)}${suffix}`,
    )

  if (entry.kind === "visits") {
    const { visit } = entry
    const { vitals } = visit
    const measured: [Key, string | number | null][] = [
      [
        "bp",
        vitals.bpSys === null || vitals.bpDia === null
          ? null
          : `${vitals.bpSys}/${vitals.bpDia}`,
      ],
      ["pulse", vitals.pulse],
      ["temp", vitals.tempC],
      ["spo2", vitals.spo2],
      ["weight", vitals.weightKg],
      ["height", vitals.heightCm],
    ]
    const written: [string, ReactNode][] =
      visit.view === "full"
        ? [
            [t("complaint"), visit.complaint],
            [t("exam"), visit.exam],
            [
              t("diagnoses"),
              visit.diagnoses.map((item) => item.text).join("\n") || null,
            ],
            [t("plan"), visit.plan],
          ]
        : []
    const rows = [
      ...written,
      ...measured.map(([key, value]): [string, ReactNode] => [
        t(key),
        value === null ? null : <Code key={key}>{value}</Code>,
      ]),
    ].filter(([, value]) => value !== null)
    return (
      <>
        {rows.length === 0 ? <p>{t("nothing")}</p> : <Rows rows={rows} />}
        <a className={LINK} href={visitHref(visit.id)}>
          {t("openVisit")}
        </a>
      </>
    )
  }

  if (entry.kind === "prescriptions") {
    const { prescription } = entry
    return (
      <>
        <ul className="space-y-1">
          {prescription.items.map((item) => (
            <li key={item.id}>
              <bdi className="font-semibold">{drugName(locale, item)}</bdi>
              {" · "}
              <bdi>{item.dose}</bdi>
              {" · "}
              <bdi>{item.frequency}</bdi>
              {" · "}
              <bdi>{item.duration}</bdi>
            </li>
          ))}
        </ul>
        {prescription.advice === null ? null : (
          <p>
            {t("advice")}: {prescription.advice}
          </p>
        )}
        <a className={LINK} href={visitHref(entry.visitId)}>
          {t("openVisit")}
        </a>
      </>
    )
  }

  if (entry.kind === "files") {
    return (
      <a
        className={LINK}
        href={attachmentContentPath(clinicId, patientId, entry.file.id)}
        download
      >
        {t("download")}
      </a>
    )
  }

  if (entry.kind === "consents") {
    const { consent } = entry
    return (
      <>
        <Rows
          rows={[
            [t("signedBy"), consent.signedBy],
            ...(consent.guardianName === null
              ? []
              : [[t("guardian"), consent.guardianName] as [string, ReactNode]]),
          ]}
        />
        <a
          className={LINK}
          href={consentPrintHref(shell, patientId, consent.id)}
        >
          {t("print")}
        </a>
      </>
    )
  }

  const { payment } = entry
  return (
    <Rows
      rows={[
        [t("receipt"), <Code key="receipt">{payment.receiptNo}</Code>],
        ...(payment.refundedPiastres > 0
          ? [
              [t("refunded"), formatEgp(payment.refundedPiastres, locale)] as [
                string,
                ReactNode,
              ],
            ]
          : []),
      ]}
    />
  )
}
