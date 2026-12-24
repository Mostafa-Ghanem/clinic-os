import { direction, featureTranslator, type Locale } from "@clinic-os/i18n"
import { normalizePatientName } from "@clinic-os/shared/patients"
import { hasPermission, type Role } from "@clinic-os/shared/permissions"
import { Combobox, type ComboboxOption } from "@clinic-os/ui/combobox"
import { Button } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import { Dialog } from "@clinic-os/ui/overlays"
import { useQuery } from "@tanstack/react-query"
import { useContext, useEffect, useState } from "react"
import { NavigationContext, sectionLinks, shellFor } from "../../navigation.ts"
import { listPatients } from "../patients/api.ts"
import { patientSectionHref } from "../patients/file.tsx"
import { searchDrugs } from "../prescriptions/api.ts"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

const t = featureTranslator(ar, en)
const WAIT_MS = 250
const SHOWN = 5

// A request is made only for what the role may read.
export function searchScope(role: Role) {
  return {
    patients: hasPermission(role, "patients:read"),
    drugs: hasPermission(role, "medical:read"),
  }
}

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), WAIT_MS)
    return () => clearTimeout(timer)
  }, [value])
  return settled
}

type Membership = { readonly clinicId: string; readonly role: Role }

function SearchResults({
  locale,
  membership,
}: {
  readonly locale: Locale
  readonly membership: Membership
}) {
  const { pathname, linksFor } = useContext(NavigationContext)
  const [query, setQuery] = useState("")
  const typed = query.trim()
  const settled = useSettled(typed)
  const may = searchScope(membership.role)
  const shell = shellFor(pathname, membership.role)
  // Each key has its own answer, so a late one for older text is never shown.
  const patients = useQuery({
    queryKey: ["search", membership.clinicId, "patients", settled],
    queryFn: ({ signal }) =>
      listPatients(membership.clinicId, { page: 1, q: settled }, signal),
    enabled: may.patients && settled !== "",
    retry: false,
  })
  const drugs = useQuery({
    queryKey: ["search", membership.clinicId, "drugs", settled],
    queryFn: ({ signal }) =>
      searchDrugs(membership.clinicId, { q: settled }, signal),
    enabled: may.drugs && settled !== "",
    retry: false,
  })
  // Answers for the text on screen only.
  const current = typed === settled && typed !== ""
  const busy =
    typed !== "" && (!current || patients.isFetching || drugs.isFetching)

  const needle = normalizePatientName(typed)
  const sections = sectionLinks(linksFor(membership), shell).filter((link) =>
    normalizePatientName(link.label).includes(needle),
  )
  const people = current ? (patients.data?.data.slice(0, SHOWN) ?? []) : []
  const medicines = current ? (drugs.data?.data.slice(0, SHOWN) ?? []) : []
  const targets = new Map<string, string>([
    ...sections.map((link, i) => [`s${i}`, link.href] as const),
    ...people.map(
      (row) => [`p${row.id}`, patientSectionHref(shell, row.id)] as const,
    ),
  ])
  const options: ComboboxOption[] = [
    ...sections.map((link, i) => ({
      id: `s${i}`,
      label: link.label,
      group: t(locale, "sections"),
    })),
    ...people.map((row) => ({
      id: `p${row.id}`,
      label: row.fullName,
      detail: row.phoneE164 ?? undefined,
      group: t(locale, "patients"),
    })),
    ...medicines.map((row) => ({
      id: `m${row.id}`,
      label:
        (locale === "ar" ? row.nameAr : row.nameEn) ??
        row.nameEn ??
        row.nameAr ??
        "",
      group: t(locale, "drugs"),
      disabled: true,
    })),
  ]

  return (
    <>
      <Combobox
        alwaysOpen
        label={t(locale, "label")}
        query={query}
        onQueryChange={setQuery}
        options={options}
        onPick={(id) => {
          const href = targets.get(id)
          if (href !== undefined) window.location.assign(href)
        }}
        emptyLabel={t(locale, "none")}
        busyLabel={busy ? t(locale, "searching") : undefined}
      />
      {busy && options.length > 0 ? (
        <p role="status" className="px-3 py-2 text-muted">
          {t(locale, "searching")}
        </p>
      ) : null}
      {medicines.length > 0 ? (
        <p className="mt-2 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          {t(locale, "drugNote")}
        </p>
      ) : null}
      {current && patients.isError ? (
        <p role="alert" className="mt-2 text-danger">
          {t(locale, "patientsFailed")}
        </p>
      ) : null}
      {current && drugs.isError ? (
        <p role="alert" className="mt-2 text-danger">
          {t(locale, "drugsFailed")}
        </p>
      ) : null}
    </>
  )
}

// The button in the app bar, and Ctrl+K (or Command+K) anywhere in it.
export function Search({
  locale,
  membership,
}: {
  readonly locale: Locale
  readonly membership: Membership
}) {
  const [open, setOpen] = useState(false)
  const may = searchScope(membership.role)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The key's place, not its letter: an Arabic keyboard types "ن" there.
      if (event.code !== "KeyK" || !(event.ctrlKey || event.metaKey)) return
      if (event.altKey || event.shiftKey) return
      // Never on top of a question that is waiting for an answer.
      if (!open && document.querySelector('[role="dialog"][data-state="open"]'))
        return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  return (
    <div
      lang={locale}
      dir={direction(locale)}
      className="flex-none wide:ms-auto"
    >
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t(locale, "title")}
        description={t(
          locale,
          may.drugs
            ? "hintMedical"
            : may.patients
              ? "hintPatients"
              : "hintSections",
        )}
        closeLabel={t(locale, "close")}
        trigger={
          <Button
            variant="ghost"
            size="icon"
            aria-label={t(locale, "open")}
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Icon name="search" />
          </Button>
        }
      >
        <SearchResults locale={locale} membership={membership} />
      </Dialog>
    </div>
  )
}
