import { DEFAULT_LOCALE, featureTranslator, type Locale } from "@clinic-os/i18n"
import type { Role } from "@clinic-os/shared/permissions"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import calendarAr from "../features/scheduling/calendar/ar.json" with {
  type: "json",
}
import calendarEn from "../features/scheduling/calendar/en.json" with {
  type: "json",
}
import {
  canViewDoctorDay,
  type DayMembership,
  DoctorDay,
} from "../features/scheduling/doctor-day.tsx"
import {
  canViewDoctorHome,
  DoctorHome,
} from "../features/scheduling/doctor-home.tsx"
import homeAr from "../features/scheduling/home/ar.json" with { type: "json" }
import homeEn from "../features/scheduling/home/en.json" with { type: "json" }
import { PhoneMatchReview } from "../features/scheduling/phone-matches.tsx"
import receptionAr from "../features/scheduling/reception/ar.json" with {
  type: "json",
}
import receptionEn from "../features/scheduling/reception/en.json" with {
  type: "json",
}
import {
  canViewReception,
  ReceptionAppointments,
} from "../features/scheduling/reception.tsx"
import waitingAr from "../features/scheduling/waiting-room/ar.json" with {
  type: "json",
}
import waitingEn from "../features/scheduling/waiting-room/en.json" with {
  type: "json",
}
import {
  canViewWaitingRoom,
  WaitingRoomPage,
} from "../features/scheduling/waiting-room.tsx"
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

const homeT = featureTranslator(homeAr, homeEn)
const calendarT = featureTranslator(calendarAr, calendarEn)
const receptionT = featureTranslator(receptionAr, receptionEn)
const waitingT = featureTranslator(waitingAr, waitingEn)

export const SCHEDULING_PATHS = {
  doctorHome: "/app/clinics/$clinicId/home",
  doctorCalendar: "/app/clinics/$clinicId/calendar",
  reception: "/reception/clinics/$clinicId/appointments",
  waitingRoom: "/reception/clinics/$clinicId/waiting-room",
} as const

type ScreenProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly membership: StaffMembership
  readonly now: string
}

// The route builder receives no locale, so screens render in the default
// locale until router.tsx threads the active locale through.
function localeOf(): Locale {
  return DEFAULT_LOCALE
}

function ScheduleScreen({
  shell,
  render,
}: {
  shell: "app" | "reception"
  render: (props: ScreenProps) => ReactNode
}) {
  const { clinicId } = useParams({ strict: false })
  const locale = localeOf()
  const now = new Date().toISOString()
  return (
    <Shell locale={locale} section={shell === "app" ? "doctor" : "reception"}>
      <ClinicSession
        locale={locale}
        renderSelectedClinic={(membership) =>
          clinicId === undefined || membership.clinicId !== clinicId
            ? null
            : render({ locale, clinicId, membership, now })
        }
      />
    </Shell>
  )
}

function dayMembership(membership: StaffMembership): DayMembership {
  return { clinicId: membership.clinicId, role: membership.role }
}

// Routes are added under the root only; router.tsx mounts them beside the
// existing /app and /reception shells.
export function buildSchedulingRoutes(root: AnyRoute): readonly AnyRoute[] {
  const doctorHome = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.doctorHome,
    component: () => (
      <ScheduleScreen
        shell="app"
        render={({ locale, clinicId, membership, now }) => (
          <DoctorHome
            locale={locale}
            membership={dayMembership(membership)}
            clinicId={clinicId}
            now={now}
          />
        )}
      />
    ),
  })
  const doctorCalendar = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.doctorCalendar,
    component: () => (
      <ScheduleScreen
        shell="app"
        render={({ locale, membership, now }) => (
          <DoctorDay
            locale={locale}
            membership={dayMembership(membership)}
            now={now}
          />
        )}
      />
    ),
  })
  const reception = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.reception,
    component: () => (
      <ScheduleScreen
        shell="reception"
        render={({ locale, membership, now }) => (
          <>
            <PhoneMatchReview
              locale={locale}
              membership={dayMembership(membership)}
            />
            <ReceptionAppointments
              locale={locale}
              membership={dayMembership(membership)}
              now={now}
            />
          </>
        )}
      />
    ),
  })
  const waitingRoom = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.waitingRoom,
    component: () => (
      <ScheduleScreen
        shell="reception"
        render={({ locale, clinicId, membership, now }) => (
          <WaitingRoomPage
            locale={locale}
            membership={membership}
            clinicId={clinicId}
            now={now}
          />
        )}
      />
    ),
  })
  return [doctorHome, doctorCalendar, reception, waitingRoom]
}

// One link per screen the membership's role may open, for this clinic only.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  const base = `/clinics/${membership.clinicId}`
  const links: LaneLink[] = []
  if (canViewDoctorHome(membership.role)) {
    links.push({
      shell: "app",
      href: `/app${base}/home`,
      label: homeT(locale, "doctorHome"),
    })
  }
  if (canViewDoctorDay(membership.role)) {
    links.push({
      shell: "app",
      href: `/app${base}/calendar`,
      label: calendarT(locale, "calendar"),
    })
  }
  if (canViewReception(membership.role)) {
    links.push({
      shell: "reception",
      href: `/reception${base}/appointments`,
      label: receptionT(locale, "reception"),
    })
  }
  if (canViewWaitingRoom(membership.role)) {
    links.push({
      shell: "reception",
      href: `/reception${base}/waiting-room`,
      label: waitingT(locale, "waitingRoom"),
    })
  }
  return links
}
