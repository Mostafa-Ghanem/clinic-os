import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, translate } from "@clinic-os/i18n"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import { DataTable, DatePicker } from "@clinic-os/ui/data"
import { Dialog, Toast } from "@clinic-os/ui/overlays"
import { lazy, Suspense, useState } from "react"

// Its own file, so staff never download the gallery.
const UiGallery = lazy(async () => ({
  default: (await import("./ui-gallery.tsx")).UiGallery,
}))

export const UI_DEMO_MIN_YEAR = 2020
export const UI_DEMO_MAX_YEAR = 2030
export const UI_DEMO_INITIAL_DATE = "2024-02-29"

type DemoRow = {
  readonly id: string
  readonly nameKey: TranslationKey
  readonly kindKey: TranslationKey
}

const DEMO_ROWS: readonly DemoRow[] = [
  {
    id: "demo-1",
    nameKey: "ui.example",
    kindKey: "services.consultation",
  },
]

const KIND_OPTIONS: ReadonlyArray<{
  readonly value: string
  readonly key: TranslationKey
}> = [
  { value: "consultation", key: "services.consultation" },
  { value: "follow_up", key: "services.follow_up" },
  { value: "procedure", key: "services.procedure" },
]

type UiDemoProps = {
  readonly locale: Locale
}

// Local-only gallery: it renders the shared UI primitives with local state
// and never calls the API. It is registered only in development builds.
export function UiDemo({ locale }: UiDemoProps) {
  const [name, setName] = useState("")
  const [kind, setKind] = useState("")
  const [date, setDate] = useState(UI_DEMO_INITIAL_DATE)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [toastOpen, setToastOpen] = useState(false)

  const columns = [
    {
      key: "name",
      label: translate(locale, "ui.name"),
      cell: (row: DemoRow) => translate(locale, row.nameKey),
    },
    {
      key: "kind",
      label: translate(locale, "services.kind"),
      cell: (row: DemoRow) => translate(locale, row.kindKey),
    },
  ]

  const kindOptions = KIND_OPTIONS.map((option) => ({
    value: option.value,
    label: translate(locale, option.key),
  }))

  return (
    <div
      className="mx-auto max-w-[85rem] space-y-8 p-4 wide:p-6 text-start"
      lang={locale}
      dir={direction(locale)}
    >
      <h1 className="text-2xl font-semibold text-slate-900">
        {translate(locale, "ui.demo")}
      </h1>

      <div className="flex flex-wrap items-end gap-4">
        <div className="min-w-48 flex-1">
          <Input
            label={translate(locale, "ui.name")}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button>{translate(locale, "services.save")}</Button>
      </div>

      <Select
        label={translate(locale, "ui.select")}
        chooseLabel={translate(locale, "ui.choose")}
        options={kindOptions}
        value={kind}
        onChange={(event) => setKind(event.target.value)}
      />

      <DatePicker
        legend={translate(locale, "ui.example")}
        value={date}
        onChange={setDate}
        locale={locale}
        minYear={UI_DEMO_MIN_YEAR}
        maxYear={UI_DEMO_MAX_YEAR}
        labels={{
          day: translate(locale, "ui.day"),
          month: translate(locale, "ui.month"),
          year: translate(locale, "ui.year"),
          choose: translate(locale, "ui.choose"),
        }}
      />

      <DataTable
        columns={columns}
        rows={DEMO_ROWS}
        getRowKey={(row) => row.id}
        caption={translate(locale, "ui.example")}
        emptyLabel={translate(locale, "ui.noRows")}
      />

      <Dialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={translate(locale, "ui.example")}
        description={translate(locale, "ui.demo")}
        closeLabel={translate(locale, "ui.close")}
        trigger={
          <Button variant="secondary">{translate(locale, "ui.open")}</Button>
        }
      >
        <p className="text-sm text-slate-700">
          {translate(locale, "ui.example")}
        </p>
      </Dialog>

      <div>
        <Button onClick={() => setToastOpen(true)}>
          {translate(locale, "ui.ok")}
        </Button>
        <Toast
          open={toastOpen}
          onOpenChange={setToastOpen}
          title={translate(locale, "services.saved")}
          closeLabel={translate(locale, "ui.close")}
          viewportLabel={translate(locale, "ui.demo")}
          direction={direction(locale)}
        />
      </div>

      <Suspense>
        <UiGallery locale={locale} />
      </Suspense>
    </div>
  )
}
