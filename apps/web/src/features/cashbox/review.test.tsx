import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { CloseFacts } from "./page.tsx"

describe("the review before closing a drawer", () => {
  it("shows the expected cash and the difference beside the count", () => {
    const markup = renderToStaticMarkup(
      <CloseFacts
        locale="en"
        countedPiastres={70000}
        expectedPiastres={78000}
      />,
    )
    expect(markup).toContain("700.00")
    expect(markup).toContain("780.00")
    expect(markup).toContain("-EGP")
  })
})
