import type { Locale } from "@clinic-os/i18n"
import { featureTranslator } from "@clinic-os/i18n"
import { Button, cx } from "@clinic-os/ui/controls"
import { useCallback, useRef, useState } from "react"
import type { StaffMembership } from "../../clinic-session.tsx"
import { PatientHistory } from "../history/history.tsx"
import type { PatientShell } from "../patients/file.tsx"
import { patientSectionHref } from "../patients/file.tsx"
import {
  canAccessPrescription,
  PrescriptionEditor,
} from "../prescriptions/editor.tsx"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }
import { VisitEditor, visitViewForMembership } from "./page.tsx"

const visitT = featureTranslator(ar, en)

type WorkspaceProps = {
  readonly locale: Locale
  readonly shell: PatientShell
  readonly clinicId: string
  readonly patientId: string
  readonly visitId: string
  readonly membership: StaffMembership
}

// The history beside the visit on a desk. On a phone two buttons switch between
// them; both stay mounted, so nothing typed is lost.
export function VisitWorkspace(props: WorkspaceProps) {
  const { locale, shell, clinicId, patientId, visitId, membership } = props
  const [pane, setPane] = useState<"visit" | "history">("visit")
  const [rxUnsaved, setRxUnsaved] = useState(false)
  const rxSave = useRef<() => Promise<boolean>>(async () => false)
  const takeSave = useCallback((save: () => Promise<boolean>) => {
    rxSave.current = save
  }, [])
  const savePrescription = useCallback(() => rxSave.current(), [])
  const base = patientSectionHref(
    shell,
    patientId,
    `/visits/${encodeURIComponent(visitId)}`,
  )

  // A role that cannot open visits gets the refusal alone, with nothing beside it.
  if (visitViewForMembership(membership, clinicId) === null)
    return (
      <VisitEditor
        locale={locale}
        clinicId={clinicId}
        patientId={patientId}
        visitId={visitId}
        membership={membership}
      />
    )

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-1 wide:hidden">
        {(["visit", "history"] as const).map((value) => (
          <Button
            key={value}
            variant={pane === value ? "default" : "secondary"}
            aria-pressed={pane === value}
            onClick={() => setPane(value)}
          >
            {visitT(locale, value === "visit" ? "paneVisit" : "paneHistory")}
          </Button>
        ))}
      </div>
      <div className="grid items-start gap-6 wide:grid-cols-2">
        <div className={cx(pane === "history" ? undefined : "max-wide:hidden")}>
          <PatientHistory
            locale={locale}
            shell={shell}
            clinicId={clinicId}
            patientId={patientId}
            membership={membership}
            excludeVisitId={visitId}
          />
        </div>
        <div
          className={cx(
            "min-w-0",
            pane === "visit" ? undefined : "max-wide:hidden",
          )}
        >
          <VisitEditor
            key={`${clinicId}:${visitId}`}
            locale={locale}
            clinicId={clinicId}
            patientId={patientId}
            visitId={visitId}
            membership={membership}
            prescriptionUnsaved={rxUnsaved}
            savePrescription={savePrescription}
          >
            {canAccessPrescription(membership, clinicId) ? (
              <div className="border-t border-line pt-4">
                <PrescriptionEditor
                  locale={locale}
                  clinicId={clinicId}
                  patientId={patientId}
                  visitId={visitId}
                  membership={membership}
                  printHref={`${base}/prescription/print`}
                  onUnsavedChange={setRxUnsaved}
                  warnOnLeave={false}
                  onSaveReady={takeSave}
                />
              </div>
            ) : null}
          </VisitEditor>
        </div>
      </div>
    </div>
  )
}
