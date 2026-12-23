import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"
import { parse } from "yaml"

interface PackageManifest {
  packageManager?: string
  scripts?: {
    test?: string
  }
}

interface WorkspaceConfig {
  packages?: string[]
}

interface TypeScriptConfig {
  compilerOptions?: {
    strict?: boolean
    noUncheckedIndexedAccess?: boolean
  }
}

describe("root toolchain", () => {
  it("keeps the workspace and compiler settings pinned", async () => {
    const packageManifest = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    ) as PackageManifest
    const workspace = parse(
      await readFile(
        new URL("../pnpm-workspace.yaml", import.meta.url),
        "utf8",
      ),
    ) as WorkspaceConfig
    const typeScript = JSON.parse(
      await readFile(new URL("../tsconfig.json", import.meta.url), "utf8"),
    ) as TypeScriptConfig

    expect(packageManifest.packageManager).toBe("pnpm@11.17.0")
    expect(workspace.packages).toEqual(["apps/*", "packages/*"])
    expect(typeScript.compilerOptions?.strict).toBe(true)
    expect(typeScript.compilerOptions?.noUncheckedIndexedAccess).toBe(true)
    expect(packageManifest.scripts?.test).toContain("--no-file-parallelism")
  })
})
