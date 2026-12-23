import { translate } from "@clinic-os/i18n"
import { describe, expect, it } from "vitest"
import { settingsQueryKey } from "./features/administration/settings.tsx"
import { APP_CLINIC, renderApp, signedInClient } from "./test-app.tsx"

describe("clinic settings route", () => {
  it("lets the owner add a service", async () => {
    const client = signedInClient("owner")
    client.setQueryData(settingsQueryKey(APP_CLINIC), {
      profile: {
        clinic: { id: APP_CLINIC, name: "عيادة تجريبية" },
        branches: [],
        providers: [],
      },
      rooms: [],
      services: [],
    })
    const markup = await renderApp(
      `/app/clinics/${APP_CLINIC}/settings`,
      client,
    )
    expect(markup).toContain(`>${translate("ar", "services.add")}</button>`)
  })
})
