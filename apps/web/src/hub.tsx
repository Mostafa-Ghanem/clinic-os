import { type Locale, translate } from "@clinic-os/i18n"
import { Icon } from "@clinic-os/ui/icons"
import { useContext } from "react"
import type { StaffMembership } from "./clinic-session.tsx"
import { NavigationContext, sectionLinks, shellFor } from "./navigation.ts"

const GROUPS = [
  ["daily", "nav.daily"],
  ["manage", "nav.manage"],
] as const

// Every section the role may open, on one page.
export function SectionsPage({
  locale,
  membership,
}: {
  readonly locale: Locale
  readonly membership: StaffMembership
}) {
  const { pathname, linksFor } = useContext(NavigationContext)
  const links = sectionLinks(
    linksFor(membership),
    shellFor(pathname, membership.role),
  )
  return (
    <div className="space-y-7 text-start">
      <h1 className="text-2xl">{translate(locale, "nav.sections")}</h1>
      {links.length === 0 ? <p>{translate(locale, "nav.noSections")}</p> : null}
      {GROUPS.map(([group, title]) => {
        const shown = links.filter((link) => link.group === group)
        return shown.length === 0 ? null : (
          <section key={group} aria-labelledby={`sections-${group}`}>
            <h2 id={`sections-${group}`} className="mb-3 text-xl">
              {translate(locale, title)}
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((link) => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    className="flex min-h-16 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3 font-semibold hover:border-pri hover:bg-pri-soft"
                  >
                    <Icon name={link.icon} className="text-pri" />
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
