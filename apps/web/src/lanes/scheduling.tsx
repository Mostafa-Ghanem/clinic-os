import { featureTranslator, type Locale, translate } from "@clinic-os/i18n"
import { type AnyRoute, createRoute, useParams } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { ClinicSession, type StaffMembership } from "../clinic-session.tsx"
import { PrevisitQueuePanel } from "../features/previsit-desk/queue.tsx"
import type { DayMembership } from "../features/scheduling/api.ts"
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
import {
  canViewWaitlist,
  WaitlistPage,
  waitlistT,
} from "../features/waitlist/page.tsx"
import { useNow } from "../lib/clock.ts"
import { documentLocale } from "../locale.ts"
import type { LaneLink, LaneMembership } from "../navigation.ts"
import { Shell } from "../shell.tsx"

const receptionT = featureTranslator(receptionAr, receptionEn)
const waitingT = featureTranslator(waitingAr, waitingEn)

export const SCHEDULING_PATHS = {
  reception: "/reception/clinics/$clinicId/appointments",
  waitingRoom: "/reception/clinics/$clinicId/waiting-room",
  waitlist: "/reception/clinics/$clinicId/waitlist",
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
    <Shell locale={locale} section="reception" layout="page">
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

export function buildSchedulingRoutes(root: AnyRoute): readonly AnyRoute[] {
  const reception = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.reception,
    component: () => (
      <ScheduleScreen
        render={({ locale, membership, now }) => (
          <>
            <PhoneMatchReview
              locale={locale}
              membership={dayMembership(membership)}
            />
            <PrevisitQueuePanel
              locale={locale}
              clinicId={membership.clinicId}
              staffRole={membership.role}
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
  const waitlist = createRoute({
    getParentRoute: () => root,
    path: SCHEDULING_PATHS.waitlist,
    component: () => (
      <ScheduleScreen
        render={({ locale, clinicId, membership, now }) => (
          <WaitlistPage
            locale={locale}
            clinicId={clinicId}
            role={membership.role}
            now={now}
          />
        )}
      />
    ),
  })
  return [reception, waitingRoom, waitlist]
}

// One link per screen the membership's role may open, for this clinic only.
export function laneNav(
  locale: Locale,
  membership: LaneMembership,
): readonly LaneLink[] {
  const base = `/clinics/${membership.clinicId}`
  const links: LaneLink[] = []
  if (canViewReception(membership.role)) {
    links.push({
      shell: "reception",
      href: `/reception${base}/appointments`,
      label: receptionT(locale, "reception"),
      tab: translate(locale, "nav.reception"),
      icon: "board",
      group: "daily",
      order: 3,
    })
  }
  if (canViewWaitingRoom(membership.role)) {
    links.push({
      shell: "reception",
      href: `/reception${base}/waiting-room`,
      label: waitingT(locale, "waitingRoom"),
      tab: translate(locale, "nav.waiting"),
      icon: "waiting",
      group: "daily",
      order: 4,
    })
  }
  if (canViewWaitlist(membership.role)) {
    links.push({
      shell: "reception",
      href: `/reception${base}/waitlist`,
      label: waitlistT(locale, "title"),
      tab: waitlistT(locale, "tab"),
      icon: "calendar",
      group: "daily",
      order: 4.5,
    })
  }
  return links
}
