import { featureTranslator, type Locale, translate } from "@clinic-os/i18n"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import type { DayMembership } from "../features/scheduling/api.ts"
import calendarAr from "../features/scheduling/calendar/ar.json" with {
  type: "json",
}
import calendarEn from "../features/scheduling/calendar/en.json" with {
  type: "json",
}
import {
  canViewDoctorDay,
  DoctorDay,
} from "../features/scheduling/doctor-day.tsx"
import {
  canViewDoctorHome,
  DoctorHome,
} from "../features/scheduling/doctor-home.tsx"
import homeAr from "../features/scheduling/home/ar.json" with { type: "json" }
import homeEn from "../features/scheduling/home/en.json" with { type: "json" }
import { useNow } from "../lib/clock.ts"
import { documentLocale } from "../locale.ts"
import type { LaneLink, LaneMembership } from "../navigation.ts"
import { Shell } from "../shell.tsx"

const homeT = featureTranslator(homeAr, homeEn)
const calendarT = featureTranslator(calendarAr, calendarEn)

export const DOCTOR_PATHS = {
  home: "/app/clinics/$clinicId/home",
  calendar: "/app/clinics/$clinicId/calendar",
} as const

type ScreenProps = {
  readonly locale: Locale
  readonly clinicId: string
  readonly membership: StaffMembership
  readonly now: string
}

function ScheduleScreen({
  render,
}: {
  render: (props: ScreenProps) => ReactNode
}) {
  const { clinicId } = useParams({ strict: false })
  const locale = documentLocale()
  const now = useNow()
  return (
    <Shell locale={locale} section="doctor" layout="page">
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

export function buildDoctorRoutes(root: AnyRoute): readonly AnyRoute[] {
  const doctorHome = createRoute({
    getParentRoute: () => root,
    path: DOCTOR_PATHS.home,
    component: () => (
      <ScheduleScreen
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
    path: DOCTOR_PATHS.calendar,
    component: () => (
      <ScheduleScreen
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
  return [doctorHome, doctorCalendar]
}

// One link per screen the membership's role may open, for this clinic only.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  const base = `/clinics/${membership.clinicId}`
  const links: LaneLink[] = []
  // The front desk may open the doctor's day, but it is not their own.
  const own = membership.role !== "secretary"
  if (canViewDoctorHome(membership.role)) {
    links.push({
      shell: "app",
      href: `/app${base}/home`,
      label: homeT(locale, "doctorHome"),
      tab: translate(locale, "nav.day"),
      icon: "day",
      group: "daily",
      order: own ? 1 : 8,
    })
  }
  if (canViewDoctorDay(membership.role)) {
    links.push({
      shell: "app",
      href: `/app${base}/calendar`,
      label: calendarT(locale, "calendar"),
      tab: translate(locale, "nav.calendar"),
      icon: "calendar",
      group: "daily",
      order: 7,
    })
  }
  return links
}
