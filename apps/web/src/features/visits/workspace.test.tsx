import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { VisitWorkspace } from "./workspace.tsx"

const CLINIC = "018f0f0f-0000-7000-8000-00000000c001"

describe("visit workspace", () => {
  it("shows a role without visit access the refusal and no history", () => {
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <VisitWorkspace
          locale="ar"
          shell="reception"
          clinicId={CLINIC}
          patientId="018f0f0f-0000-7000-8000-00000000c002"
          visitId="018f0f0f-0000-7000-8000-00000000c003"
          membership={{
            clinicId: CLINIC,
            clinicName: "عيادة تجريبية",
            role: "secretary",
          }}
        />
      </QueryClientProvider>,
    )
    expect(markup).not.toContain("history-title")
    expect(markup).not.toContain("aria-pressed")
  })
})
