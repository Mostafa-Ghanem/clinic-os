import type { Locale, TranslationKey } from "@clinic-os/i18n"
import { direction, featureTranslator, translate } from "@clinic-os/i18n"
import {
  branchCreateSchema,
  branchPatchSchema,
  type ClinicProfile,
  clinicPatchSchema,
  providerPatchSchema,
  roomCreateSchema,
  type roomKindSchema,
  roomPatchSchema,
} from "@clinic-os/shared/administration"
import type { Role } from "@clinic-os/shared/permissions"
import {
  type Service,
  serviceListSchema,
  serviceSchema,
} from "@clinic-os/shared/services"
import { Button, Input, Select } from "@clinic-os/ui/controls"
import {
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type { FormEvent, ReactNode } from "react"
import { useState } from "react"
import { ApiError, apiRequest, type ResponseSchema } from "../../lib/client.ts"
import { accessLost, StaleNotice } from "../../lib/stale-notice.tsx"
import { createService, updateService } from "../services/api.ts"
import { ServiceForm } from "../services/form.tsx"
import ar from "./ar.json" with { type: "json" }
import en from "./en.json" with { type: "json" }

export type RoomKind = ReturnType<typeof roomKindSchema.parse>
export type BranchCreate = ReturnType<typeof branchCreateSchema.parse>
export type BranchPatch = ReturnType<typeof branchPatchSchema.parse>
export type RoomCreate = ReturnType<typeof roomCreateSchema.parse>
export type RoomPatch = ReturnType<typeof roomPatchSchema.parse>
export type ProviderPatch = ReturnType<typeof providerPatchSchema.parse>
export type ClinicPatch = ReturnType<typeof clinicPatchSchema.parse>
type Branch = ClinicProfile["branches"][number]
type Provider = ClinicProfile["providers"][number]

export type RoomRecord = {
  id: string
  branchId: string
  name: string
  kind: RoomKind
}

export type SettingsSnapshot = {
  readonly profile: ClinicProfile
  readonly rooms: readonly RoomRecord[]
  readonly services: readonly Service[]
}

// Settings reads and writes go through this gateway. The services routes
// already exist and are called live. The clinic, branch, room and provider
// endpoints belong to the T1-A3 API packet, so they use the mock until then.
export interface AdministrationGateway {
  readSettings(
    clinicId: string,
  ): Promise<{ profile: ClinicProfile; rooms: readonly RoomRecord[] }>
  listServices(clinicId: string): Promise<readonly Service[]>
  renameClinic(clinicId: string, patch: ClinicPatch): Promise<void>
  createBranch(clinicId: string, input: BranchCreate): Promise<void>
  patchBranch(
    clinicId: string,
    branchId: string,
    patch: BranchPatch,
  ): Promise<void>
  createRoom(clinicId: string, input: RoomCreate): Promise<void>
  patchRoom(clinicId: string, roomId: string, patch: RoomPatch): Promise<void>
  patchProvider(
    clinicId: string,
    providerId: string,
    patch: ProviderPatch,
  ): Promise<void>
  patchServiceProviders(
    clinicId: string,
    serviceId: string,
    providerIds: readonly string[],
  ): Promise<void>
}

export type SaveOutcome =
  | { readonly status: "saved" }
  | { readonly status: "failed"; readonly messageKey: TranslationKey }
  | { readonly status: "busy" }

export type DoctorChoice =
  | { readonly mode: "all" }
  | { readonly mode: "named"; readonly providerIds: readonly string[] }

const t = featureTranslator(ar, en)

export function settingsQueryKey(clinicId: string) {
  return ["administration", "settings", clinicId] as const
}

export function scheduleQueryKey(clinicId: string) {
  return ["administration", "schedule", clinicId] as const
}

// An empty choice means every doctor and sends an empty array. Named doctors
// with nothing selected return null, so the caller must not call the API.
export function buildServiceProviderPatch(
  choice: DoctorChoice,
): { providerIds: string[] } | null {
  if (choice.mode === "all") {
    return { providerIds: [] }
  }
  if (choice.providerIds.length === 0) {
    return null
  }
  return { providerIds: [...new Set(choice.providerIds)] }
}

function optionalText(value: string): string | undefined {
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function nullableText(value: string): string | null {
  return optionalText(value) ?? null
}

// The room patch carries only name and kind, so a room cannot move branches.
export function buildRoomPatch(name: string, kind: string): RoomPatch | null {
  const parsed = roomPatchSchema.safeParse({ name, kind })
  return parsed.success ? parsed.data : null
}

export function buildRoomCreate(
  branchId: string,
  name: string,
  kind: string,
): RoomCreate | null {
  const parsed = roomCreateSchema.safeParse({ branchId, name, kind })
  return parsed.success ? parsed.data : null
}

export function buildProviderPatch(
  displayName: string,
  specialtyCode: string,
  licenseNo: string,
): ProviderPatch | null {
  const parsed = providerPatchSchema.safeParse({
    displayName,
    specialtyCode: nullableText(specialtyCode),
    licenseNo: nullableText(licenseNo),
  })
  return parsed.success ? parsed.data : null
}

// The branch schema has no null, so an empty address or phone is left out and
// the stored value stays as it is. Clearing a field needs a schema change.
export function buildBranchCreate(
  name: string,
  address: string,
  phone: string,
): BranchCreate | null {
  const parsed = branchCreateSchema.safeParse({
    name,
    address: optionalText(address),
    phone: optionalText(phone),
  })
  return parsed.success ? parsed.data : null
}

export function buildBranchPatch(
  name: string,
  address: string,
  phone: string,
): BranchPatch | null {
  const parsed = branchPatchSchema.safeParse({
    name,
    address: nullableText(address),
    phone: nullableText(phone),
  })
  return parsed.success ? parsed.data : null
}

export function buildClinicPatch(name: string): ClinicPatch | null {
  const parsed = clinicPatchSchema.safeParse({ name })
  return parsed.success ? parsed.data : null
}

// One save at a time. A second request while one is pending returns busy and
// never calls the action.
export function createSaveGate() {
  let pending = false
  return {
    isPending: () => pending,
    async run(save: () => Promise<SaveOutcome>): Promise<SaveOutcome> {
      if (pending) {
        return { status: "busy" }
      }
      pending = true
      try {
        return await save()
      } finally {
        pending = false
      }
    },
  }
}

// Maps a failed load to the base message key. Non-API failures show the
// generic internal message, never raw error text.
export function loadErrorKey(error: unknown): TranslationKey {
  return error instanceof ApiError ? error.messageKey : "errors.internal"
}

// Runs one write. Only the selected clinic's settings and schedule keys are
// refreshed, and only after the write succeeds. A failed write leaves the
// cache alone.
export async function runSave(
  queryClient: QueryClient,
  clinicId: string,
  action: () => Promise<void>,
): Promise<SaveOutcome> {
  try {
    await action()
  } catch (error: unknown) {
    if (error instanceof ApiError) {
      return { status: "failed", messageKey: error.messageKey }
    }
    throw error
  }
  await queryClient.invalidateQueries({ queryKey: settingsQueryKey(clinicId) })
  await queryClient.invalidateQueries({ queryKey: scheduleQueryKey(clinicId) })
  return { status: "saved" }
}

const serviceEnvelope: ResponseSchema<Service> = {
  parse(input: unknown): Service {
    if (typeof input !== "object" || input === null || !("data" in input)) {
      throw new TypeError("Invalid service envelope")
    }
    return serviceSchema.parse(input.data)
  },
}

const SERVICE_PAGE_SIZE = 100

function servicesPath(clinicId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}/services`
}

// Live services adapter, for the gateway that registration assembles.
export async function listAllServices(
  clinicId: string,
): Promise<readonly Service[]> {
  const services: Service[] = []
  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({
      page: String(page),
      pageSize: String(SERVICE_PAGE_SIZE),
    })
    const list = await apiRequest(
      `${servicesPath(clinicId)}?${query.toString()}`,
      serviceListSchema,
    )
    services.push(...list.data)
    if (list.data.length === 0 || services.length >= list.total) {
      return services
    }
  }
}

export async function patchServiceDoctors(
  clinicId: string,
  serviceId: string,
  providerIds: readonly string[],
): Promise<void> {
  await apiRequest(
    `${servicesPath(clinicId)}/${encodeURIComponent(serviceId)}`,
    serviceEnvelope,
    { method: "PATCH", body: { providerIds } },
  )
}

type MockClinic = {
  name: string
  branches: Branch[]
  rooms: RoomRecord[]
  providers: Provider[]
}

// Synthetic seed for the mock gateway only.
function seedClinic(): MockClinic {
  return {
    name: "عيادة تجريبية",
    branches: [
      {
        id: "018f0000-0000-7000-8000-000000000101",
        name: "الفرع الرئيسي",
        address: null,
        phone: null,
      },
    ],
    rooms: [
      {
        id: "018f0000-0000-7000-8000-000000000201",
        branchId: "018f0000-0000-7000-8000-000000000101",
        name: "غرفة 1",
        kind: "consultation",
      },
    ],
    providers: [
      {
        id: "018f0000-0000-7000-8000-000000000301",
        displayName: "د. تجريبي",
        specialtyCode: null,
        licenseNo: null,
      },
    ],
  }
}

function notFound(): never {
  throw new ApiError(404, "NOT_FOUND", "errors.notFound")
}

// In-memory settings store, scoped per clinic ID. Replaced when T1-A3 lands.
// Test double only. Production must pass a gateway backed by the real API.
export function createMockSettingsGateway(
  listServices: AdministrationGateway["listServices"],
  patchServiceProviders: AdministrationGateway["patchServiceProviders"],
): AdministrationGateway {
  const clinics = new Map<string, MockClinic>()
  let sequence = 1
  const clinicFor = (clinicId: string): MockClinic => {
    let clinic = clinics.get(clinicId)
    if (clinic === undefined) {
      clinic = seedClinic()
      clinics.set(clinicId, clinic)
    }
    return clinic
  }
  const newId = (): string => {
    sequence += 1
    return `018f0000-0000-7000-8000-${String(sequence).padStart(12, "0")}`
  }
  return {
    async readSettings(clinicId) {
      const clinic = clinicFor(clinicId)
      return {
        profile: {
          clinic: { id: clinicId, name: clinic.name },
          branches: clinic.branches.map((branch) => ({ ...branch })),
          providers: clinic.providers.map((provider) => ({ ...provider })),
        },
        rooms: clinic.rooms.map((room) => ({ ...room })),
      }
    },
    listServices,
    async renameClinic(clinicId, patch) {
      clinicFor(clinicId).name = patch.name
    },
    async createBranch(clinicId, input) {
      clinicFor(clinicId).branches.push({
        id: newId(),
        name: input.name,
        address: input.address ?? null,
        phone: input.phone ?? null,
      })
    },
    async patchBranch(clinicId, branchId, patch) {
      const branch = clinicFor(clinicId).branches.find(
        (item) => item.id === branchId,
      )
      if (branch === undefined) notFound()
      if (patch.name !== undefined) branch.name = patch.name
      if (patch.address !== undefined) branch.address = patch.address
      if (patch.phone !== undefined) branch.phone = patch.phone
    },
    async createRoom(clinicId, input) {
      const clinic = clinicFor(clinicId)
      if (!clinic.branches.some((item) => item.id === input.branchId)) {
        notFound()
      }
      clinic.rooms.push({
        id: newId(),
        branchId: input.branchId,
        name: input.name,
        kind: input.kind,
      })
    },
    async patchRoom(clinicId, roomId, patch) {
      const room = clinicFor(clinicId).rooms.find((item) => item.id === roomId)
      if (room === undefined) notFound()
      if (patch.name !== undefined) room.name = patch.name
      if (patch.kind !== undefined) room.kind = patch.kind
    },
    async patchProvider(clinicId, providerId, patch) {
      const provider = clinicFor(clinicId).providers.find(
        (item) => item.id === providerId,
      )
      if (provider === undefined) notFound()
      if (patch.displayName !== undefined) {
        provider.displayName = patch.displayName
      }
      if (patch.specialtyCode !== undefined) {
        provider.specialtyCode = patch.specialtyCode
      }
      if (patch.licenseNo !== undefined) provider.licenseNo = patch.licenseNo
    },
    patchServiceProviders,
  }
}

async function loadSnapshot(
  gateway: AdministrationGateway,
  clinicId: string,
): Promise<SettingsSnapshot> {
  const [settings, services] = await Promise.all([
    gateway.readSettings(clinicId),
    gateway.listServices(clinicId),
  ])
  return { ...settings, services }
}

export type AdministrationSettingsProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly role: Role
  // Required. There is no default: the in-memory mock below is for tests only,
  // and a screen without a real gateway must not accept owner edits.
  readonly gateway: AdministrationGateway
}

type SectionKey = "clinic" | "branches" | "rooms" | "doctors" | "services"

type Runner = (action: () => Promise<void>) => Promise<SaveOutcome>

type Context = {
  readonly locale: Locale
  readonly clinicId: string
  readonly busy: boolean
  readonly run: Runner
  readonly gateway: AdministrationGateway
}

const SECTION = "space-y-4"
const ROW = "space-y-3 rounded-xl border border-line bg-surface p-4"
const CHOICE_ROW = "flex min-h-11 items-center gap-3"
const ACTIONS = "flex flex-wrap items-center gap-3"
const TEXT_FIELD = "text-start"

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={SECTION}>
      <h2 className="text-xl font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function SaveButton({ ctx }: { ctx: Context }) {
  return (
    <Button type="submit" disabled={ctx.busy}>
      {ctx.busy
        ? t(ctx.locale, "settings.saving")
        : t(ctx.locale, "settings.save")}
    </Button>
  )
}

function ValidationText({ ctx, show }: { ctx: Context; show: boolean }) {
  return show ? (
    <p role="alert" className="text-start text-sm text-danger">
      {translate(ctx.locale, "errors.validation")}
    </p>
  ) : null
}

function ClinicSection({ ctx, name }: { ctx: Context; name: string }) {
  const [draft, setDraft] = useState(name)
  const [invalid, setInvalid] = useState(false)
  return (
    <Section title={t(ctx.locale, "settings.clinicSection")}>
      <form
        noValidate
        className={ROW}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          const patch = buildClinicPatch(draft)
          setInvalid(patch === null)
          if (patch === null) return
          void ctx.run(() => ctx.gateway.renameClinic(ctx.clinicId, patch))
        }}
      >
        <Input
          name="clinicName"
          label={t(ctx.locale, "settings.clinicName")}
          value={draft}
          disabled={ctx.busy}
          onChange={(event) => setDraft(event.target.value)}
          aria-invalid={invalid}
          className={TEXT_FIELD}
        />
        <ValidationText ctx={ctx} show={invalid} />
        <div className={ACTIONS}>
          <SaveButton ctx={ctx} />
        </div>
      </form>
    </Section>
  )
}

function BranchRow({ ctx, branch }: { ctx: Context; branch: Branch }) {
  const [name, setName] = useState(branch.name)
  const [address, setAddress] = useState(branch.address ?? "")
  const [phone, setPhone] = useState(branch.phone ?? "")
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const patch = buildBranchPatch(name, address, phone)
        setInvalid(patch === null)
        if (patch === null) return
        void ctx.run(() =>
          ctx.gateway.patchBranch(ctx.clinicId, branch.id, patch),
        )
      }}
    >
      <Input
        name={`branch-name-${branch.id}`}
        label={t(ctx.locale, "settings.branch")}
        value={name}
        disabled={ctx.busy}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        name={`branch-address-${branch.id}`}
        label={t(ctx.locale, "settings.address")}
        value={address}
        disabled={ctx.busy}
        onChange={(event) => setAddress(event.target.value)}
      />
      <Input
        name={`branch-phone-${branch.id}`}
        label={t(ctx.locale, "settings.phone")}
        value={phone}
        disabled={ctx.busy}
        dir="ltr"
        inputMode="tel"
        placeholder={t(ctx.locale, "settings.phoneHint")}
        onChange={(event) => setPhone(event.target.value)}
      />
      <ValidationText ctx={ctx} show={invalid} />
      <div className={ACTIONS}>
        <SaveButton ctx={ctx} />
      </div>
    </form>
  )
}

function BranchCreateForm({ ctx }: { ctx: Context }) {
  const [name, setName] = useState("")
  const [address, setAddress] = useState("")
  const [phone, setPhone] = useState("")
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const input = buildBranchCreate(name, address, phone)
        setInvalid(input === null)
        if (input === null) return
        const outcome = await ctx.run(() =>
          ctx.gateway.createBranch(ctx.clinicId, input),
        )
        if (outcome.status === "saved") {
          setName("")
          setAddress("")
          setPhone("")
        }
      }}
    >
      <Input
        name="new-branch-name"
        label={t(ctx.locale, "settings.branchName")}
        value={name}
        disabled={ctx.busy}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        name="new-branch-address"
        label={t(ctx.locale, "settings.address")}
        value={address}
        disabled={ctx.busy}
        onChange={(event) => setAddress(event.target.value)}
      />
      <Input
        name="new-branch-phone"
        label={t(ctx.locale, "settings.phone")}
        value={phone}
        disabled={ctx.busy}
        dir="ltr"
        inputMode="tel"
        placeholder={t(ctx.locale, "settings.phoneHint")}
        onChange={(event) => setPhone(event.target.value)}
      />
      <ValidationText ctx={ctx} show={invalid} />
      <div className={ACTIONS}>
        <Button type="submit" variant="secondary" disabled={ctx.busy}>
          {t(ctx.locale, "settings.addBranch")}
        </Button>
      </div>
    </form>
  )
}

function BranchesSection({
  ctx,
  branches,
}: {
  ctx: Context
  branches: readonly Branch[]
}) {
  return (
    <Section title={t(ctx.locale, "settings.branchesSection")}>
      {branches.length === 0 ? (
        <p role="status">{t(ctx.locale, "settings.empty")}</p>
      ) : (
        branches.map((branch) => (
          <BranchRow
            key={`${branch.id}:${branch.name}:${branch.address ?? ""}:${branch.phone ?? ""}`}
            ctx={ctx}
            branch={branch}
          />
        ))
      )}
      <BranchCreateForm ctx={ctx} />
    </Section>
  )
}

function roomKindOptions(locale: Locale) {
  return [
    { value: "consultation", label: t(locale, "settings.consultation") },
    { value: "procedure", label: t(locale, "settings.procedure") },
    { value: "other", label: t(locale, "settings.other") },
  ] as const
}

function RoomRow({
  ctx,
  room,
  branchName,
}: {
  ctx: Context
  room: RoomRecord
  branchName: string
}) {
  const [name, setName] = useState(room.name)
  const [kind, setKind] = useState<string>(room.kind)
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const patch = buildRoomPatch(name, kind)
        setInvalid(patch === null)
        if (patch === null) return
        void ctx.run(() => ctx.gateway.patchRoom(ctx.clinicId, room.id, patch))
      }}
    >
      <p className="text-sm text-muted">
        {t(ctx.locale, "settings.branch")}: {branchName}
      </p>
      <Input
        name={`room-name-${room.id}`}
        label={t(ctx.locale, "settings.roomName")}
        value={name}
        disabled={ctx.busy}
        onChange={(event) => setName(event.target.value)}
      />
      <Select
        name={`room-kind-${room.id}`}
        label={t(ctx.locale, "settings.roomType")}
        options={roomKindOptions(ctx.locale)}
        value={kind}
        disabled={ctx.busy}
        onChange={(event) => setKind(event.target.value)}
      />
      <ValidationText ctx={ctx} show={invalid} />
      <div className={ACTIONS}>
        <SaveButton ctx={ctx} />
      </div>
    </form>
  )
}

function RoomCreateForm({
  ctx,
  branches,
}: {
  ctx: Context
  branches: readonly Branch[]
}) {
  const [branchId, setBranchId] = useState("")
  const [name, setName] = useState("")
  const [kind, setKind] = useState<string>("consultation")
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const input = buildRoomCreate(branchId, name, kind)
        setInvalid(input === null)
        if (input === null) return
        const outcome = await ctx.run(() =>
          ctx.gateway.createRoom(ctx.clinicId, input),
        )
        if (outcome.status === "saved") setName("")
      }}
    >
      <Select
        name="new-room-branch"
        label={t(ctx.locale, "settings.branch")}
        chooseLabel={t(ctx.locale, "settings.branch")}
        options={branches.map((branch) => ({
          value: branch.id,
          label: branch.name,
        }))}
        value={branchId}
        disabled={ctx.busy}
        onChange={(event) => setBranchId(event.target.value)}
      />
      <Input
        name="new-room-name"
        label={t(ctx.locale, "settings.roomName")}
        value={name}
        disabled={ctx.busy}
        onChange={(event) => setName(event.target.value)}
      />
      <Select
        name="new-room-kind"
        label={t(ctx.locale, "settings.roomType")}
        options={roomKindOptions(ctx.locale)}
        value={kind}
        disabled={ctx.busy}
        onChange={(event) => setKind(event.target.value)}
      />
      <ValidationText ctx={ctx} show={invalid} />
      <div className={ACTIONS}>
        <Button type="submit" variant="secondary" disabled={ctx.busy}>
          {t(ctx.locale, "settings.addRoom")}
        </Button>
      </div>
    </form>
  )
}

function RoomsSection({
  ctx,
  branches,
  rooms,
}: {
  ctx: Context
  branches: readonly Branch[]
  rooms: readonly RoomRecord[]
}) {
  const branchName = (id: string) =>
    branches.find((branch) => branch.id === id)?.name ?? ""
  return (
    <Section title={t(ctx.locale, "settings.roomsSection")}>
      {rooms.length === 0 ? (
        <p role="status">{t(ctx.locale, "settings.empty")}</p>
      ) : (
        rooms.map((room) => (
          <RoomRow
            key={`${room.id}:${room.name}:${room.kind}`}
            ctx={ctx}
            room={room}
            branchName={branchName(room.branchId)}
          />
        ))
      )}
      {branches.length === 0 ? null : (
        <RoomCreateForm ctx={ctx} branches={branches} />
      )}
    </Section>
  )
}

function ProviderRow({ ctx, provider }: { ctx: Context; provider: Provider }) {
  const [displayName, setDisplayName] = useState(provider.displayName)
  const [specialty, setSpecialty] = useState(provider.specialtyCode ?? "")
  const [license, setLicense] = useState(provider.licenseNo ?? "")
  const [invalid, setInvalid] = useState(false)
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const patch = buildProviderPatch(displayName, specialty, license)
        setInvalid(patch === null)
        if (patch === null) return
        void ctx.run(() =>
          ctx.gateway.patchProvider(ctx.clinicId, provider.id, patch),
        )
      }}
    >
      <Input
        name={`provider-name-${provider.id}`}
        label={t(ctx.locale, "settings.displayName")}
        value={displayName}
        disabled={ctx.busy}
        onChange={(event) => setDisplayName(event.target.value)}
      />
      <Input
        name={`provider-specialty-${provider.id}`}
        label={t(ctx.locale, "settings.specialty")}
        value={specialty}
        disabled={ctx.busy}
        dir="ltr"
        onChange={(event) => setSpecialty(event.target.value)}
      />
      <Input
        name={`provider-license-${provider.id}`}
        label={t(ctx.locale, "settings.license")}
        value={license}
        disabled={ctx.busy}
        dir="ltr"
        onChange={(event) => setLicense(event.target.value)}
      />
      <ValidationText ctx={ctx} show={invalid} />
      <div className={ACTIONS}>
        <SaveButton ctx={ctx} />
      </div>
    </form>
  )
}

function DoctorsSection({
  ctx,
  providers,
}: {
  ctx: Context
  providers: readonly Provider[]
}) {
  return (
    <Section title={t(ctx.locale, "settings.doctors")}>
      {providers.length === 0 ? (
        <p role="status">{t(ctx.locale, "settings.empty")}</p>
      ) : (
        providers.map((provider) => (
          <ProviderRow
            key={`${provider.id}:${provider.displayName}:${provider.specialtyCode ?? ""}:${provider.licenseNo ?? ""}`}
            ctx={ctx}
            provider={provider}
          />
        ))
      )}
    </Section>
  )
}

function ServiceRow({
  ctx,
  service,
  providers,
}: {
  ctx: Context
  service: Service
  providers: readonly Provider[]
}) {
  const initialNamed = service.providerIds.length > 0
  const [mode, setMode] = useState<"all" | "named">(
    initialNamed ? "named" : "all",
  )
  const [selected, setSelected] = useState<readonly string[]>(
    service.providerIds,
  )
  const [invalid, setInvalid] = useState(false)
  const groupName = `service-doctors-${service.id}`
  return (
    <form
      noValidate
      className={ROW}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        const choice: DoctorChoice =
          mode === "all"
            ? { mode: "all" }
            : { mode: "named", providerIds: selected }
        const patch = buildServiceProviderPatch(choice)
        setInvalid(patch === null)
        if (patch === null) return
        void ctx.run(() =>
          ctx.gateway.patchServiceProviders(
            ctx.clinicId,
            service.id,
            patch.providerIds,
          ),
        )
      }}
    >
      <p className="text-lg font-semibold">{service.nameAr}</p>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">
          {t(ctx.locale, "settings.serviceDoctors")}
        </legend>
        <p className="text-sm text-muted">
          {t(ctx.locale, "settings.allDoctorsHint")}
        </p>
        <label className={CHOICE_ROW}>
          <input
            type="radio"
            className="size-5 flex-none"
            name={groupName}
            value="all"
            checked={mode === "all"}
            disabled={ctx.busy}
            onChange={() => setMode("all")}
          />
          {t(ctx.locale, "settings.allDoctors")}
        </label>
        <label className={CHOICE_ROW}>
          <input
            type="radio"
            className="size-5 flex-none"
            name={groupName}
            value="named"
            checked={mode === "named"}
            disabled={ctx.busy}
            onChange={() => setMode("named")}
          />
          {t(ctx.locale, "settings.namedDoctors")}
        </label>
        {mode === "named"
          ? providers.map((provider) => (
              <label key={provider.id} className={`ms-6 ${CHOICE_ROW}`}>
                <input
                  type="checkbox"
                  className="size-5 flex-none"
                  name={`service-${service.id}-provider`}
                  value={provider.id}
                  checked={selected.includes(provider.id)}
                  disabled={ctx.busy}
                  onChange={(event) =>
                    setSelected((previous) =>
                      event.target.checked
                        ? [...previous, provider.id]
                        : previous.filter((id) => id !== provider.id),
                    )
                  }
                />
                {provider.displayName}
              </label>
            ))
          : null}
      </fieldset>
      {invalid ? (
        <p role="alert" className="text-start text-sm text-danger">
          {t(ctx.locale, "settings.pickDoctor")}
        </p>
      ) : null}
      <div className={ACTIONS}>
        <SaveButton ctx={ctx} />
      </div>
    </form>
  )
}

// The shared service form, for adding a service and for editing one.
function ServiceEditor({
  ctx,
  service,
}: {
  ctx: Context
  service: Service | null
}) {
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        {translate(
          ctx.locale,
          service === null ? "services.add" : "services.edit",
        )}
      </Button>
    )
  }
  return (
    <div className={ROW}>
      <ServiceForm
        locale={ctx.locale}
        current={service}
        pending={pending}
        onCancel={() => setOpen(false)}
        onSave={async (save) => {
          setPending(true)
          try {
            await (save.mode === "create"
              ? createService(ctx.clinicId, save.input)
              : updateService(ctx.clinicId, service?.id ?? "", save.input))
            await queryClient.invalidateQueries({
              queryKey: settingsQueryKey(ctx.clinicId),
            })
            setOpen(false)
          } finally {
            setPending(false)
          }
        }}
      />
    </div>
  )
}

function ServicesSection({
  ctx,
  services,
  providers,
}: {
  ctx: Context
  services: readonly Service[]
  providers: readonly Provider[]
}) {
  return (
    <Section title={t(ctx.locale, "settings.servicesSection")}>
      {services.length === 0 ? (
        <p role="status">{t(ctx.locale, "settings.empty")}</p>
      ) : (
        services.map((service) => (
          <div key={`${service.id}:${service.updatedAt}`} className="space-y-2">
            <ServiceRow ctx={ctx} service={service} providers={providers} />
            <ServiceEditor ctx={ctx} service={service} />
          </div>
        ))
      )}
      <ServiceEditor ctx={ctx} service={null} />
    </Section>
  )
}

export function AdministrationSettings({
  locale,
  clinicId,
  role,
  gateway,
}: AdministrationSettingsProps) {
  const queryClient = useQueryClient()
  const owner = role === "owner"
  const [gate] = useState(createSaveGate)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{
    readonly tone: "success" | "error"
    readonly text: string
  } | null>(null)
  const [shown, setShown] = useState<SectionKey>("clinic")
  const query = useQuery({
    queryKey: settingsQueryKey(clinicId),
    queryFn: () => loadSnapshot(gateway, clinicId),
    enabled: owner,
  })

  const run: Runner = async (action) => {
    if (gate.isPending()) {
      return { status: "busy" }
    }
    setBusy(true)
    setNotice(null)
    const outcome = await gate.run(() => runSave(queryClient, clinicId, action))
    setBusy(false)
    if (outcome.status === "saved") {
      setNotice({ tone: "success", text: t(locale, "settings.saved") })
    } else if (outcome.status === "failed") {
      setNotice({ tone: "error", text: translate(locale, outcome.messageKey) })
    }
    return outcome
  }

  const frame = (children: ReactNode) => (
    <div
      lang={locale}
      dir={direction(locale)}
      className="mx-auto max-w-4xl space-y-4 text-start"
    >
      {children}
    </div>
  )

  if (!owner) {
    return frame(<p role="status">{t(locale, "settings.denied")}</p>)
  }
  if (query.isPending) {
    return frame(<p role="status">{t(locale, "settings.loading")}</p>)
  }
  if (query.isError && (query.data === undefined || accessLost(query.error))) {
    const messageKey = loadErrorKey(query.error)
    return frame(
      <>
        <p role="alert">{translate(locale, messageKey)}</p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          {t(locale, "settings.retry")}
        </Button>
      </>,
    )
  }

  const snapshot = query.data
  if (snapshot === undefined) {
    return frame(<p role="status">{t(locale, "settings.loading")}</p>)
  }
  const ctx: Context = { locale, clinicId, busy, run, gateway }
  const sections: readonly {
    readonly key: SectionKey
    readonly label: string
    readonly content: ReactNode
  }[] = [
    {
      key: "clinic",
      label: t(locale, "settings.clinicSection"),
      content: <ClinicSection ctx={ctx} name={snapshot.profile.clinic.name} />,
    },
    {
      key: "branches",
      label: t(locale, "settings.branchesSection"),
      content: (
        <BranchesSection ctx={ctx} branches={snapshot.profile.branches} />
      ),
    },
    {
      key: "rooms",
      label: t(locale, "settings.roomsSection"),
      content: (
        <RoomsSection
          ctx={ctx}
          branches={snapshot.profile.branches}
          rooms={snapshot.rooms}
        />
      ),
    },
    {
      key: "doctors",
      label: t(locale, "settings.doctors"),
      content: (
        <DoctorsSection ctx={ctx} providers={snapshot.profile.providers} />
      ),
    },
    {
      key: "services",
      label: t(locale, "settings.servicesSection"),
      content: (
        <ServicesSection
          ctx={ctx}
          services={snapshot.services}
          providers={snapshot.profile.providers}
        />
      ),
    },
  ]
  return frame(
    <>
      <h1 className="text-2xl">{t(locale, "settings.title")}</h1>
      {query.isError ? (
        <StaleNotice locale={locale} onRetry={() => void query.refetch()} />
      ) : null}
      {notice === null ? null : (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={
            notice.tone === "error"
              ? "rounded-lg bg-danger-soft px-4 py-3 text-danger"
              : "rounded-lg bg-ok-soft px-4 py-3 text-ok"
          }
        >
          {notice.text}
        </p>
      )}
      <div className="grid gap-4 wide:grid-cols-[14rem_1fr] wide:items-start">
        <nav
          aria-label={t(locale, "settings.index")}
          className="flex flex-wrap gap-2 wide:sticky wide:top-20 wide:flex-col"
        >
          {sections.map((section) => (
            <Button
              key={section.key}
              variant="secondary"
              aria-current={shown === section.key ? "true" : undefined}
              className="aria-[current=true]:border-pri aria-[current=true]:bg-pri-soft aria-[current=true]:inset-ring aria-[current=true]:inset-ring-pri wide:justify-start"
              onClick={() => setShown(section.key)}
            >
              {section.label}
            </Button>
          ))}
        </nav>
        <div>
          {/* Hidden, not removed: half-typed changes stay while looking around. */}
          {sections.map((section) => (
            <div key={section.key} hidden={shown !== section.key}>
              {section.content}
            </div>
          ))}
        </div>
      </div>
    </>,
  )
}
