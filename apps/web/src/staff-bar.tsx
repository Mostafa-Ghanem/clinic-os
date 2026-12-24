import { direction, type Locale, translate } from "@clinic-os/i18n"
import { Button, cx } from "@clinic-os/ui/controls"
import { Icon } from "@clinic-os/ui/icons"
import { Menu, type MenuItem } from "@clinic-os/ui/overlays"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useContext, useState } from "react"
import {
  chooseClinic,
  selectedMembership,
  useChosenClinic,
} from "./clinic-choice.ts"
import {
  restoreSessionAfterClinicSwitch,
  type StaffMembership,
  type StaffSession,
  signOutStaff,
  useStaffSession,
} from "./clinic-session.tsx"
import { Search } from "./features/search/dialog.tsx"
import { ApiError } from "./lib/client.ts"
import { noticeT } from "./lib/stale-notice.tsx"
import { confirmLeaving, signOutIfSafe } from "./lib/unsaved.ts"
import {
  isCurrent,
  NavigationContext,
  sectionLinks,
  shellFor,
} from "./navigation.ts"

const PHONE_TABS = 4

export function useSelectedMembership(): StaffMembership | null {
  const session = useStaffSession().data ?? null
  const { pathname } = useContext(NavigationContext)
  const chosen = useChosenClinic()
  return session === null ? null : selectedMembership(session, pathname, chosen)
}

const TAB =
  "inline-flex min-h-11 flex-auto items-center justify-center gap-2 rounded-lg px-1.5 py-1 text-center font-semibold whitespace-nowrap text-muted hover:bg-sunken aria-[current=page]:bg-pri-soft aria-[current=page]:text-ink max-wide:min-h-13 max-wide:flex-1 max-wide:flex-col max-wide:gap-0 max-wide:text-sm lg:px-3"

// One list of sections: tabs in the bar on a desk, a bottom bar on a phone.
export function StaffTabs({ locale }: { readonly locale: Locale }) {
  const { pathname, linksFor } = useContext(NavigationContext)
  const membership = useSelectedMembership()
  if (membership === null) return null
  const links = sectionLinks(
    linksFor(membership),
    shellFor(pathname, membership.role),
  )
  const daily = links.filter((link) => link.group === "daily")
  const onSections = pathname === "/app" || pathname === "/reception"
  return (
    <nav
      aria-label={translate(locale, "nav.main")}
      className="staff-tabs flex gap-1"
    >
      {daily.map((link, index) => (
        <a
          key={link.href}
          href={link.href}
          aria-current={isCurrent(pathname, link.href) ? "page" : undefined}
          className={cx(
            TAB,
            index < PHONE_TABS ? undefined : "max-[85rem]:hidden",
          )}
        >
          <Icon name={link.icon} />
          {link.tab ?? link.label}
        </a>
      ))}
      <a
        href="/app"
        aria-current={onSections ? "page" : undefined}
        className={TAB}
      >
        <Icon name="sections" />
        {translate(locale, "nav.more")}
      </a>
    </nav>
  )
}

export function StaffSearch({ locale }: { readonly locale: Locale }) {
  const membership = useSelectedMembership()
  return membership === null ? null : (
    <Search locale={locale} membership={membership} />
  )
}

export function AccountMenu({ locale }: { readonly locale: Locale }) {
  const session = useStaffSession().data ?? null
  return session === null ? null : (
    <SignedInMenu locale={locale} session={session} />
  )
}

function SignedInMenu({
  locale,
  session,
}: {
  readonly locale: Locale
  readonly session: StaffSession
}) {
  const queryClient = useQueryClient()
  const selected = useSelectedMembership()
  const signOut = useMutation({
    mutationFn: () => signOutStaff(queryClient),
  })
  const [unsent, setUnsent] = useState<"refused" | "silent" | null>(null)
  const [sending, setSending] = useState(false)
  const askToDiscard = () => window.confirm(noticeT(locale, "discard"))
  const others =
    selected === null
      ? []
      : session.memberships.filter((item) => item !== selected)
  const items: readonly MenuItem[] = [
    ...others.map((item) => ({
      key: item.clinicId,
      label: `${translate(locale, "account.switchTo")} ${item.clinicName}`,
      onSelect: () => {
        if (!confirmLeaving(askToDiscard)) return
        restoreSessionAfterClinicSwitch(queryClient, session)
        chooseClinic(item.clinicId)
        // The open page may show a patient of the clinic being left.
        window.location.assign("/app")
      },
    })),
    {
      key: "password",
      label: translate(locale, "account.password"),
      onSelect: () => window.location.assign("/account/password"),
    },
    {
      key: "sign-out",
      label: translate(locale, "app.signOut"),
      disabled: signOut.isPending || sending,
      onSelect: () => {
        setUnsent(null)
        void signOutIfSafe({
          confirm: askToDiscard,
          sending: setSending,
          sendFailed: setUnsent,
          signOut: () => signOut.mutate(),
        })
      },
    },
  ]
  return (
    <>
      <Menu
        direction={direction(locale)}
        trigger={
          <Button
            variant="ghost"
            size="icon"
            aria-label={translate(locale, "account.menu")}
          >
            <Icon name="account" />
          </Button>
        }
        heading={
          selected === null ? undefined : (
            <>
              <span className="block font-semibold">{selected.clinicName}</span>
              <span className="block text-sm text-muted">
                {translate(locale, `roles.${selected.role}`)}
              </span>
            </>
          )
        }
        items={items}
      />
      {sending ? (
        <p
          role="status"
          className="fixed inset-x-3 top-16 z-30 mx-auto max-w-md rounded-lg border border-line bg-surface px-4 py-3 shadow-lift"
        >
          {noticeT(locale, "sendingChanges")}
        </p>
      ) : null}
      {signOut.isError || unsent !== null ? (
        <div
          role="alert"
          className="fixed inset-x-3 top-16 z-30 mx-auto flex max-w-md flex-wrap items-center justify-between gap-2 rounded-lg border border-danger bg-danger-soft px-4 py-3 text-danger shadow-lift"
        >
          <p>
            {unsent !== null
              ? noticeT(
                  locale,
                  unsent === "silent" ? "sendSilent" : "sendFailed",
                )
              : translate(
                  locale,
                  signOut.error instanceof ApiError
                    ? signOut.error.messageKey
                    : "errors.internal",
                )}
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              setUnsent(null)
              signOut.reset()
            }}
          >
            {translate(locale, "ui.close")}
          </Button>
        </div>
      ) : null}
    </>
  )
}
