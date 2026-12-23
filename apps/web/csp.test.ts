import { readFile } from "node:fs/promises"
import { expect, it } from "vitest"
import { contentSecurityPolicy, PAGE_CSP } from "./csp.ts"

it("puts a strict policy ahead of every script in the built page", async () => {
  const page = await readFile(new URL("./index.html", import.meta.url), "utf8")
  const plugin = contentSecurityPolicy()
  // The dev server injects inline styles and a socket, so it stays without one.
  expect(plugin.apply).toBe("build")
  const built = plugin.transformIndexHtml(page)
  const policy = built.indexOf(
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_CSP}" />`,
  )
  expect(policy).toBeGreaterThan(-1)
  expect(policy).toBeLessThan(built.indexOf("<script"))
  expect(PAGE_CSP.split("; ")).toContain("script-src 'self'")
  expect(PAGE_CSP).not.toContain("unsafe-eval")
  expect(PAGE_CSP).toContain("object-src 'none'")
})
