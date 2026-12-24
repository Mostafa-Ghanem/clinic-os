import { direction, featureTranslator, type Locale } from "@clinic-os/i18n"
import { Board, BoardCard } from "@clinic-os/ui/board"
import { Choice } from "@clinic-os/ui/choice"
import { Combobox } from "@clinic-os/ui/combobox"
import { Button, TextArea } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import { Menu, Toast } from "@clinic-os/ui/overlays"
import { EmptyState, ErrorState, Loading } from "@clinic-os/ui/states"
import { AllergyAlert, Tag } from "@clinic-os/ui/tag"
import { Timeline } from "@clinic-os/ui/timeline"
import { useState } from "react"
import ar from "./ui-gallery/ar.json" with { type: "json" }
import en from "./ui-gallery/en.json" with { type: "json" }

const translateGallery = featureTranslator(ar, en)

const STEPS = ["booked", "arrived", "inRoom", "done"] as const
type Step = (typeof STEPS)[number]
const ACTIONS = {
  booked: "toArrived",
  arrived: "toInRoom",
  inRoom: "toDone",
} as const

function fill(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "")
}

// Every shared component with synthetic content, for whoever builds a screen.
export function UiGallery({ locale }: { readonly locale: Locale }) {
  const t = (key: keyof typeof ar) => translateGallery(locale, key)
  const [kind, setKind] = useState("exam")
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState("")
  const [column, setColumn] = useState<string>("booked")
  const [toast, setToast] = useState("")
  const [undo, setUndo] = useState<{ id: string; from: Step } | null>(null)
  const [steps, setSteps] = useState<Readonly<Record<string, Step>>>({
    patientA: "booked",
    patientB: "arrived",
    patientC: "done",
  })
  const nameOf = (id: string) =>
    t(id === "patientA" || id === "patientB" ? id : "patientC")

  function move(id: string, to: string) {
    const from = steps[id] ?? "booked"
    const target = STEPS.find((step) => step === to)
    if (target === undefined) return
    if (STEPS.indexOf(target) !== STEPS.indexOf(from) + 1) {
      setUndo(null)
      setToast(fill(t("refused"), { column: t(target) }))
      return
    }
    setSteps({ ...steps, [id]: target })
    setUndo({ id, from })
    setToast(fill(t("moved"), { name: nameOf(id), column: t(target) }))
  }

  const options = [
    { id: "patientA", label: t("patientA"), detail: "+201000000001" },
    { id: "patientB", label: t("patientB"), detail: "+201000000002" },
    { id: "cashbox", label: t("cashbox") },
  ]
    .filter((option) => option.label.includes(query))
    .map((option) => ({
      ...option,
      group: t(option.id === "cashbox" ? "pages" : "patients"),
    }))

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h2 className="text-xl">{t("buttons")}</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="big">{t("main")}</Button>
          <Button variant="secondary">{t("secondary")}</Button>
          <Button variant="danger">{t("danger")}</Button>
          <Button variant="ghost">{t("ghost")}</Button>
          <Button disabled>{t("disabled")}</Button>
        </div>
        <Choice
          legend={t("kind")}
          value={kind}
          onChange={setKind}
          options={[
            { value: "exam", label: t("exam") },
            { value: "follow", label: t("follow") },
            { value: "procedure", label: t("procedure"), disabled: true },
          ]}
        />
        <Combobox
          label={t("search")}
          query={query}
          onQueryChange={setQuery}
          options={options}
          onPick={(id) => {
            setPicked(id)
            setQuery("")
          }}
          emptyLabel={t("noMatch")}
        />
        {picked === "" ? null : (
          <p role="status">
            {t("picked")}:{" "}
            {picked === "cashbox" ? t("cashbox") : nameOf(picked)}
          </p>
        )}
        <TextArea label={t("note")} name="note" />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl">{t("tags")}</h2>
        <div className="flex flex-wrap gap-2">
          <Tag>{t("exam")}</Tag>
          <Tag tone="waiting">{t("waiting")}</Tag>
          <Tag tone="good">{t("paid")}</Tag>
          <Tag tone="waiting">{t("due")}</Tag>
          <Tag tone="danger">{t("allergy")}</Tag>
          <Tag tone="brand">{t("inRoom")}</Tag>
          <Tag tone="later">{t("later")}</Tag>
        </div>
        <AllergyAlert
          state="recorded"
          title={t("allergy")}
          items={[{ id: "1", name: t("penicillin"), severity: t("severe") }]}
        />
        <AllergyAlert state="unknown" text={t("unknownAllergy")} />
        <AllergyAlert state="none" text={t("noAllergy")} />
        <AllergyAlert state="restricted" text={t("restricted")} />
        <AllergyAlert
          state="failed"
          text={t("failed")}
          retryLabel={t("retry")}
          onRetry={() => setToast(t("loading"))}
        />
        <ErrorState
          title={t("failed")}
          detail={t("failedHelp")}
          retryLabel={t("retry")}
          onRetry={() => setToast(t("loading"))}
        />
        <Loading label={t("loading")} rows={2} />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl">{t("history")}</h2>
        <Timeline
          label={t("history")}
          items={[
            {
              id: "1",
              icon: "visit",
              title: t("visit"),
              kind: t("follow"),
              date: t("today"),
              detail: t("detail"),
            },
            {
              id: "2",
              icon: "prescription",
              title: t("prescription"),
              kind: t("follow"),
              date: t("today"),
              detail: t("detail"),
            },
            {
              id: "3",
              icon: "test",
              title: t("test"),
              kind: t("exam"),
              date: t("lastMonth"),
              detail: t("detail"),
            },
          ]}
        />
      </section>

      <section className="space-y-3">
        <h2 className="text-xl">{t("board")}</h2>
        <Board
          label={t("board")}
          direction={direction(locale)}
          selected={column}
          onSelect={setColumn}
          onMove={move}
          labels={{
            help: t("help"),
            move: (name) => fill(t("move"), { name }),
            picked: (name, to) => fill(t("holding"), { name, column: to }),
            dropped: t("dropped"),
          }}
          columns={STEPS.map((key) => ({
            key,
            label: t(key),
            empty: <EmptyState title={t("empty")} detail={t("emptyHelp")} />,
          }))}
          items={Object.entries(steps).map(([id, step]) => {
            const next = STEPS[STEPS.indexOf(step) + 1] ?? null
            return {
              id,
              column: step,
              next,
              name: nameOf(id),
              content: (
                <BoardCard
                  title={nameOf(id)}
                  facts={t("facts")}
                  tags={
                    step === "arrived" ? (
                      <Tag tone="waiting">{t("waiting")}</Tag>
                    ) : undefined
                  }
                  menu={
                    <Menu
                      direction={direction(locale)}
                      trigger={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`${t("more")}: ${nameOf(id)}`}
                        >
                          <Icon name="more" />
                        </Button>
                      }
                      items={[
                        {
                          key: "cancel",
                          label: t("cancel"),
                          danger: true,
                          onSelect: () => setToast(t("cancel")),
                        },
                      ]}
                    />
                  }
                  action={
                    step === "done" || next === null ? undefined : (
                      <Button
                        variant="secondary"
                        onClick={() => move(id, next)}
                      >
                        {t(ACTIONS[step])}
                      </Button>
                    )
                  }
                />
              ),
            }
          })}
        />
      </section>

      <Toast
        open={toast !== ""}
        onOpenChange={(open) => {
          if (!open) setToast("")
        }}
        title={toast}
        closeLabel={t("close")}
        viewportLabel={t("board")}
        direction={direction(locale)}
        action={
          undo === null
            ? undefined
            : {
                label: t("undo"),
                onAction: () => setSteps({ ...steps, [undo.id]: undo.from }),
              }
        }
      />
    </div>
  )
}
