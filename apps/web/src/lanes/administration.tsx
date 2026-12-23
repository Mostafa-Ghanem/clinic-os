import type { Locale } from "@clinic-os/i18n"
import { featureTranslator, translate } from "@clinic-os/i18n"
import {
  type ClinicProfile,
  clinicProfileSchema,
  roomKindSchema,
} from "@clinic-os/shared/administration"
import type { Role } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import {
  AcceptInvitePage,
  OwnPasswordPage,
  StaffResetPage,
} from "../features/account/pages.tsx"
import settingsAr from "../features/administration/ar.json" with {
  type: "json",
}
import settingsEn from "../features/administration/en.json" with {
  type: "json",
}
import hoursAr from "../features/administration/hours/ar.json" with {
  type: "json",
}
import hoursEn from "../features/administration/hours/en.json" with {
  type: "json",
}
import {
  canWriteSchedule,
  WorkingHours,
} from "../features/administration/hours.tsx"
import {
  type AdministrationGateway,
  AdministrationSettings,
  type BranchCreate,
  type BranchPatch,
  type ClinicPatch,
  listAllServices,
  type ProviderPatch,
  patchServiceDoctors,
  type RoomCreate,
  type RoomKind,
  type RoomPatch,
  type RoomRecord,
} from "../features/administration/settings.tsx"
import staffAr from "../features/administration/staff/ar.json" with {
  type: "json",
}
import staffEn from "../features/administration/staff/en.json" with {
  type: "json",
}
import { canManageStaff, StaffPage } from "../features/administration/staff.tsx"
import auditAr from "../features/audit/ar.json" with { type: "json" }
import auditEn from "../features/audit/en.json" with { type: "json" }
import { AuditHistory, canReadAudit } from "../features/audit/page.tsx"
import { BookingSettingsPage } from "../features/booking-settings/page.tsx"
import templateAr from "../features/booking-settings/templates/ar.json" with {
  type: "json",
}
import templateEn from "../features/booking-settings/templates/en.json" with {
  type: "json",
}
import {
  BookingTemplateEditor,
  canEditBookingSettings,
} from "../features/booking-settings/templates.tsx"
import { apiRequest, type ResponseSchema } from "../lib/client.ts"
import { Shell } from "../shell.tsx"

export type LaneLink = {
  shell: "app" | "reception"
  href: string
  label: string
}

export type LaneMembership = {
  clinicId: string
  role: Role
}

// Lane builders take no locale yet. T1-07c adds an optional locale argument
// in router.tsx, so until then the Arabic default is used everywhere here.
const LANE_LOCALE: Locale = "ar"

const settingsT = featureTranslator(settingsAr, settingsEn)
const hoursT = featureTranslator(hoursAr, hoursEn)
const staffT = featureTranslator(staffAr, staffEn)
const auditT = featureTranslator(auditAr, auditEn)
const templateT = featureTranslator(templateAr, templateEn)

const ANY_RESPONSE: ResponseSchema<unknown> = {
  parse(input: unknown): unknown {
    return input
  },
}

function dataOf<T>(schema: ResponseSchema<T>): ResponseSchema<T> {
  return {
    parse(input: unknown): T {
      if (typeof input !== "object" || input === null || !("data" in input)) {
        throw new TypeError("Invalid response envelope")
      }
      return schema.parse(input.data)
    },
  }
}

function parseRooms(value: unknown): readonly RoomRecord[] {
  if (!Array.isArray(value)) {
    throw new TypeError("Invalid rooms")
  }
  return value.map((item: unknown): RoomRecord => {
    if (
      typeof item !== "object" ||
      item === null ||
      !("id" in item) ||
      !("branchId" in item) ||
      !("name" in item) ||
      !("kind" in item) ||
      typeof item.id !== "string" ||
      typeof item.branchId !== "string" ||
      typeof item.name !== "string"
    ) {
      throw new TypeError("Invalid room")
    }
    const kind: RoomKind = roomKindSchema.parse(item.kind)
    return { id: item.id, branchId: item.branchId, name: item.name, kind }
  })
}

const roomsEnvelope: ResponseSchema<readonly RoomRecord[]> = {
  parse(input: unknown): readonly RoomRecord[] {
    if (typeof input !== "object" || input === null || !("data" in input)) {
      throw new TypeError("Invalid response envelope")
    }
    const data = input.data
    if (typeof data !== "object" || data === null || !("rooms" in data)) {
      throw new TypeError("Invalid settings payload")
    }
    return parseRooms(data.rooms)
  },
}

function basePath(clinicId: string): string {
  return `/v1/clinics/${encodeURIComponent(clinicId)}`
}

// The live gateway for the administration screens. Every clinic, branch, room
// and provider write goes through apiRequest. The in-memory mock in
// settings.tsx is a test double and is never imported here.
export function createLiveAdministrationGateway(): AdministrationGateway {
  return {
    async readSettings(clinicId) {
      const base = basePath(clinicId)
      const [profile, rooms] = await Promise.all([
        apiRequest<ClinicProfile>(
          `${base}/profile`,
          dataOf(clinicProfileSchema),
        ),
        apiRequest(`${base}/settings`, roomsEnvelope),
      ])
      return { profile, rooms }
    },
    listServices: listAllServices,
    async renameClinic(clinicId: string, patch: ClinicPatch) {
      await apiRequest(`${basePath(clinicId)}/settings`, ANY_RESPONSE, {
        method: "PATCH",
        body: patch,
      })
    },
    async createBranch(clinicId: string, input: BranchCreate) {
      await apiRequest(`${basePath(clinicId)}/branches`, ANY_RESPONSE, {
        method: "POST",
        body: input,
      })
    },
    async patchBranch(clinicId: string, branchId: string, patch: BranchPatch) {
      await apiRequest(
        `${basePath(clinicId)}/branches/${encodeURIComponent(branchId)}`,
        ANY_RESPONSE,
        { method: "PATCH", body: patch },
      )
    },
    async createRoom(clinicId: string, input: RoomCreate) {
      await apiRequest(`${basePath(clinicId)}/rooms`, ANY_RESPONSE, {
        method: "POST",
        body: input,
      })
    },
    async patchRoom(clinicId: string, roomId: string, patch: RoomPatch) {
      await apiRequest(
        `${basePath(clinicId)}/rooms/${encodeURIComponent(roomId)}`,
        ANY_RESPONSE,
        { method: "PATCH", body: patch },
      )
    },
    async patchProvider(
      clinicId: string,
      providerId: string,
      patch: ProviderPatch,
    ) {
      await apiRequest(
        `${basePath(clinicId)}/providers/${encodeURIComponent(providerId)}`,
        ANY_RESPONSE,
        { method: "PATCH", body: patch },
      )
    },
    patchServiceProviders: patchServiceDoctors,
  }
}

const liveGateway = createLiveAdministrationGateway()

export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  const base = `/app/clinics/${encodeURIComponent(membership.clinicId)}`
  const links: LaneLink[] = []
  if (membership.role === "owner") {
    links.push({
      shell: "app",
      href: `${base}/settings`,
      label: settingsT(locale, "settings.title"),
    })
    links.push({
      shell: "app",
      href: "/app/booking-settings",
      label: templateT(locale, "title"),
    })
  }
  if (canWriteSchedule(membership.role)) {
    links.push({
      shell: "app",
      href: `${base}/hours`,
      label: hoursT(locale, "title"),
    })
  }
  if (canManageStaff(membership.role)) {
    links.push({
      shell: "app",
      href: `${base}/staff`,
      label: staffT(locale, "title"),
    })
  }
  if (canReadAudit(membership.role)) {
    links.push({
      shell: "app",
      href: `${base}/audit`,
      label: auditT(locale, "title"),
    })
  }
  return links
}

// Renders one clinic screen inside the app shell. A clinic in the URL must match
// the membership, so a page never opens for another clinic. A URL without one
// uses the selected clinic.
function ClinicRoute({
  render,
}: {
  readonly render: (membership: StaffMembership) => ReactNode
}) {
  const params = useParams({ strict: false })
  const clinicId = params.clinicId
  return (
    <Shell locale={LANE_LOCALE} section="doctor">
      <ClinicSession
        locale={LANE_LOCALE}
        renderSelectedClinic={(membership) =>
          clinicId === undefined || membership.clinicId === clinicId
            ? render(membership)
            : null
        }
      />
    </Shell>
  )
}

export function buildAdministrationRoutes(root: AnyRoute): readonly AnyRoute[] {
  const bookingSettingsRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/booking-settings",
    component: () => (
      <ClinicRoute
        render={(membership) =>
          canEditBookingSettings(membership.role) ? (
            <BookingSettingsPage
              locale={LANE_LOCALE}
              clinicId={membership.clinicId}
              templateEditor={BookingTemplateEditor}
            />
          ) : (
            <p role="alert">{translate(LANE_LOCALE, "errors.forbidden")}</p>
          )
        }
      />
    ),
  })
  const settingsRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/clinics/$clinicId/settings",
    component: () => (
      <ClinicRoute
        render={(membership) => (
          <AdministrationSettings
            locale={LANE_LOCALE}
            clinicId={membership.clinicId}
            role={membership.role}
            gateway={liveGateway}
          />
        )}
      />
    ),
  })
  const hoursRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/clinics/$clinicId/hours",
    component: () => (
      <ClinicRoute
        render={(membership) => (
          <WorkingHours locale={LANE_LOCALE} membership={membership} />
        )}
      />
    ),
  })
  const staffRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/clinics/$clinicId/staff",
    component: () => (
      <ClinicRoute
        render={(membership) => (
          <StaffPage locale={LANE_LOCALE} membership={membership} />
        )}
      />
    ),
  })
  const auditRoute = createRoute({
    getParentRoute: () => root,
    path: "/app/clinics/$clinicId/audit",
    component: () => (
      <ClinicRoute
        render={(membership) => (
          <AuditHistory locale={LANE_LOCALE} membership={membership} />
        )}
      />
    ),
  })
  const acceptInviteRoute = createRoute({
    getParentRoute: () => root,
    path: "/staff/accept-invite",
    component: () => <AcceptInvitePage locale={LANE_LOCALE} />,
  })
  const resetPasswordRoute = createRoute({
    getParentRoute: () => root,
    path: "/staff/reset-password",
    component: () => <StaffResetPage locale={LANE_LOCALE} />,
  })
  const ownPasswordRoute = createRoute({
    getParentRoute: () => root,
    path: "/account/password",
    component: () => (
      <Shell locale={LANE_LOCALE} section="doctor">
        <OwnPasswordPage locale={LANE_LOCALE} />
      </Shell>
    ),
  })
  return [
    bookingSettingsRoute,
    settingsRoute,
    hoursRoute,
    staffRoute,
    auditRoute,
    acceptInviteRoute,
    resetPasswordRoute,
    ownPasswordRoute,
  ]
}
