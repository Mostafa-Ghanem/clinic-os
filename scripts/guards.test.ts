import { execFileSync, spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { parse, stringify } from "yaml"

interface RepoFixture {
  readonly dir: string
  readonly base: string
  write(path: string, text: string): void
  git(...args: string[]): string
}

interface LockDocument {
  importers: Record<string, Record<string, unknown>>
  packages: Record<string, unknown>
  snapshots: Record<string, unknown>
}

function writeFile(root: string, path: string, text: string): void {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, text)
}

function makeRepo(files: Readonly<Record<string, string>>): RepoFixture {
  const root = resolve(".turbo")
  mkdirSync(root, { recursive: true })
  const dir = mkdtempSync(join(root, "guards-"))
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
  for (const [path, text] of Object.entries(files)) {
    writeFile(dir, path, text)
  }
  git("init", "--quiet")
  git("add", ".")
  git(
    "-c",
    "user.name=Guard Test",
    "-c",
    "user.email=guard@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "base",
  )
  return {
    dir,
    base: git("rev-parse", "HEAD").trim(),
    write: (path, text) => writeFile(dir, path, text),
    git,
  }
}

function withRepo(
  files: Readonly<Record<string, string>>,
  action: (fixture: RepoFixture) => void,
): void {
  const fixture = makeRepo(files)
  try {
    action(fixture)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
}

function packet(
  filesAllowed: readonly string[],
  options: {
    readonly id?: string
    readonly filesReadonly?: readonly string[]
    readonly allowedNewDeps?: readonly string[]
    readonly allowedWorkspaceOptions?: readonly string[]
  } = {},
): string {
  return stringify({
    id: options.id ?? "fixture",
    files_allowed: filesAllowed,
    files_readonly: options.filesReadonly ?? [],
    allowed_new_deps: options.allowedNewDeps ?? [],
    ...(options.allowedWorkspaceOptions === undefined
      ? {}
      : { allowed_workspace_options: options.allowedWorkspaceOptions }),
  })
}

function runGuard(
  scriptName: "check-scope.ts" | "check-deps.ts",
  dir: string,
  base: string,
): ReturnType<typeof spawnSync> {
  return spawnSync(
    process.execPath,
    ["--experimental-strip-types", fileURL(scriptName), "packet.yaml", base],
    { cwd: dir, encoding: "utf8" },
  )
}

function fileURL(scriptName: string): string {
  return fileURLToPath(new URL(`./${scriptName}`, import.meta.url))
}

function expectGuardStatus(
  result: ReturnType<typeof spawnSync>,
  status: number,
): void {
  expect(result.status).toBe(status)
  expect(result.error).toBeUndefined()
}

function lockEntry(
  specifier: string,
  version = specifier,
): Record<string, string> {
  return { specifier, version }
}

function lockDocument(
  webDependencies: Readonly<Record<string, string>> = {},
): LockDocument {
  return {
    importers: {
      ".": {
        devDependencies: { yaml: lockEntry("2.9.1") },
      },
      "apps/web": {
        dependencies: Object.fromEntries(
          Object.entries(webDependencies).map(([name, specifier]) => [
            name,
            lockEntry(specifier),
          ]),
        ),
      },
      "apps/api": {
        dependencies: { "@scope/other": lockEntry("1.0.0") },
      },
    },
    packages: {},
    snapshots: {},
  }
}

function webManifest(
  dependencies: Readonly<Record<string, string>> = {},
): string {
  return JSON.stringify({ name: "web", dependencies }, null, 2)
}

function depsFixture(
  allowedNewDeps: readonly string[] = [],
  webDependencies: Readonly<Record<string, string>> = {},
): RepoFixture {
  return makeRepo({
    "packet.yaml": packet(
      [
        "package.json",
        "apps/web/package.json",
        "pnpm-lock.yaml",
        "pnpm-workspace.yaml",
      ],
      { allowedNewDeps },
    ),
    "package.json": JSON.stringify({
      name: "fixture",
      packageManager: "pnpm@11.17.0",
      devDependencies: { yaml: "2.9.1" },
    }),
    "pnpm-workspace.yaml":
      "packages:\n  - apps/*\n  - packages/*\nstrictPeerDependencies: true\nallowBuilds:\n  esbuild: false\n",
    "apps/web/package.json": webManifest(webDependencies),
    "apps/api/package.json": JSON.stringify({
      name: "api",
      dependencies: { "@scope/other": "1.0.0" },
    }),
    "pnpm-lock.yaml": stringify(lockDocument(webDependencies)),
  })
}

function withDepsFixture(
  action: (fixture: RepoFixture) => void,
  allowedNewDeps: readonly string[] = [],
  webDependencies: Readonly<Record<string, string>> = {},
): void {
  const fixture = depsFixture(allowedNewDeps, webDependencies)
  try {
    action(fixture)
  } finally {
    rmSync(fixture.dir, { recursive: true, force: true })
  }
}

function mutateWebDependency(
  fixture: RepoFixture,
  name: string,
  specifier: string,
): void {
  const manifest = JSON.parse(
    readFileSync(join(fixture.dir, "apps/web/package.json"), "utf8"),
  ) as { dependencies: Record<string, string> }
  manifest.dependencies[name] = specifier
  fixture.write("apps/web/package.json", JSON.stringify(manifest, null, 2))
  const lock = parse(
    readFileSync(join(fixture.dir, "pnpm-lock.yaml"), "utf8"),
  ) as LockDocument
  const webImporter = lock.importers["apps/web"]
  const dependencies = webImporter?.dependencies as Record<string, unknown>
  dependencies[name] = lockEntry(specifier, specifier.replace(/^\^/, ""))
  fixture.write("pnpm-lock.yaml", stringify(lock))
}

function readLock(fixture: RepoFixture): LockDocument {
  return parse(
    readFileSync(join(fixture.dir, "pnpm-lock.yaml"), "utf8"),
  ) as LockDocument
}

function writeLock(fixture: RepoFixture, lock: LockDocument): void {
  fixture.write("pnpm-lock.yaml", stringify(lock))
}

function editManifest(
  fixture: RepoFixture,
  path: string,
  edit: (manifest: Record<string, unknown>) => void,
): void {
  const manifest = JSON.parse(
    readFileSync(join(fixture.dir, path), "utf8"),
  ) as Record<string, unknown>
  edit(manifest)
  fixture.write(path, JSON.stringify(manifest, null, 2))
}

const emptyScopeFiles = {
  "packet.yaml": packet([]),
  "a.ts": "export const value = 1\n",
  "b.ts": "export const value = 2\n",
}

describe("check-scope", () => {
  it("passes a clean check-only packet", () => {
    withRepo({ "packet.yaml": packet([]) }, ({ dir, base }) => {
      const result = runGuard("check-scope.ts", dir, base)
      expectGuardStatus(result, 0)
      expect(result.stdout).toContain("SCOPE PASS")
    })
  })

  it("passes an allowed committed path", () => {
    withRepo(
      { ...emptyScopeFiles, "packet.yaml": packet(["a.ts"]) },
      (fixture) => {
        fixture.write("a.ts", "export const value = 3\n")
        fixture.git("add", "a.ts")
        fixture.git(
          "-c",
          "user.name=Guard Test",
          "-c",
          "user.email=guard@example.invalid",
          "commit",
          "--quiet",
          "-m",
          "allowed",
        )
        expectGuardStatus(
          runGuard("check-scope.ts", fixture.dir, fixture.base),
          0,
        )
      },
    )
  })

  it("rejects a staged disallowed path", () => {
    withRepo(emptyScopeFiles, (fixture) => {
      fixture.write("a.ts", "export const value = 3\n")
      fixture.git("add", "a.ts")
      expectGuardStatus(
        runGuard("check-scope.ts", fixture.dir, fixture.base),
        1,
      )
    })
  })

  it("rejects an unstaged disallowed path", () => {
    withRepo(emptyScopeFiles, (fixture) => {
      fixture.write("a.ts", "export const value = 3\n")
      expectGuardStatus(
        runGuard("check-scope.ts", fixture.dir, fixture.base),
        1,
      )
    })
  })

  it("rejects a newly untracked disallowed path", () => {
    withRepo(emptyScopeFiles, (fixture) => {
      fixture.write("new.ts", "export const value = 3\n")
      const result = runGuard("check-scope.ts", fixture.dir, fixture.base)
      expectGuardStatus(result, 1)
      expect(result.stderr).toContain("new.ts")
    })
  })

  it("reports the old path when a rename leaves it disallowed", () => {
    withRepo(
      { "packet.yaml": packet(["b.ts"]), "a.ts": "export const a = 1\n" },
      (fixture) => {
        renameSync(join(fixture.dir, "a.ts"), join(fixture.dir, "b.ts"))
        fixture.git("add", "-A")
        const result = runGuard("check-scope.ts", fixture.dir, fixture.base)
        expectGuardStatus(result, 1)
        expect(result.stderr).toContain("a.ts")
      },
    )
  })

  it("rejects a path declared both writable and read-only", () => {
    withRepo(
      {
        "packet.yaml": packet(["a.ts"], { filesReadonly: ["a.ts"] }),
        "a.ts": "",
      },
      ({ dir, base }) =>
        expectGuardStatus(runGuard("check-scope.ts", dir, base), 1),
    )
  })

  it.each([
    ["absolute path", ["/src/file.ts"]],
    ["dot-dot segment", ["src/../outside.ts"]],
    ["glob syntax", ["src/*.ts"]],
    ["Windows separators", ["src\\file.ts"]],
    ["Windows case aliases", ["Src/file.ts", "src/file.ts"]],
  ])("rejects unusable packet paths: %s", (_name, paths) => {
    withRepo({ "packet.yaml": packet(paths) }, ({ dir, base }) => {
      expectGuardStatus(runGuard("check-scope.ts", dir, base), 1)
    })
  })

  it("rejects an untracked path for an empty write list", () => {
    withRepo({ "packet.yaml": packet([]) }, (fixture) => {
      fixture.write("outside.ts", "export const outside = true\n")
      expectGuardStatus(
        runGuard("check-scope.ts", fixture.dir, fixture.base),
        1,
      )
    })
  })
})

describe("check-deps", () => {
  it("allows an approved exact direct pin and transitive lock changes", () => {
    withDepsFixture(
      (fixture) => {
        mutateWebDependency(fixture, "@scope/lib", "1.2.3")
        const lock = readLock(fixture)
        lock.packages["@scope/lib@1.2.3"] = {
          resolution: { integrity: "sha512-test" },
        }
        lock.snapshots["@scope/lib@1.2.3"] = { dependencies: {} }
        writeLock(fixture, lock)
        const result = runGuard("check-deps.ts", fixture.dir, fixture.base)
        expectGuardStatus(result, 0)
        expect(result.stdout).toContain("DEPS PASS")
      },
      ["@scope/lib@1.2.3"],
    )
  })

  it("allows a permitted web-to-shared workspace edge", () => {
    withDepsFixture((fixture) => {
      mutateWebDependency(fixture, "@clinic-os/shared", "workspace:*")
      const lock = readLock(fixture)
      const webImporter = lock.importers["apps/web"]
      if (webImporter === undefined) {
        throw new Error("web importer is missing")
      }
      const dependencies = webImporter.dependencies as Record<
        string,
        Record<string, string>
      >
      const sharedEntry = dependencies["@clinic-os/shared"]
      if (sharedEntry === undefined) {
        throw new Error("shared importer entry is missing")
      }
      sharedEntry.version = "link:../../packages/shared"
      writeLock(fixture, lock)
      expectGuardStatus(runGuard("check-deps.ts", fixture.dir, fixture.base), 0)
    })
  })

  interface RejectionCase {
    readonly name: string
    readonly allowed?: readonly string[]
    readonly webDependencies?: Readonly<Record<string, string>>
    readonly edit: (fixture: RepoFixture) => void
    readonly message?: string
  }

  const rejectedChanges: readonly RejectionCase[] = [
    {
      name: "semver range",
      allowed: ["@scope/lib@1.2.3"],
      edit: (fixture) => mutateWebDependency(fixture, "@scope/lib", "^1.2.3"),
    },
    {
      name: "undeclared exact pin",
      edit: (fixture) => mutateWebDependency(fixture, "@scope/lib", "1.2.3"),
    },
    {
      name: "forbidden web-to-db workspace edge",
      edit: (fixture) =>
        mutateWebDependency(fixture, "@clinic-os/db", "workspace:*"),
    },
    {
      name: "unapproved dependency removal",
      webDependencies: { "@scope/old": "1.2.3" },
      edit: (fixture) => {
        fixture.write("apps/web/package.json", webManifest())
        const lock = readLock(fixture)
        const webImporter = lock.importers["apps/web"]
        if (webImporter === undefined) {
          throw new Error("web importer is missing")
        }
        webImporter.dependencies = {}
        writeLock(fixture, lock)
      },
    },
    {
      name: "unrelated importer edit",
      message: "unrelated lockfile importer edit",
      edit: (fixture) => {
        const lock = readLock(fixture)
        const apiImporter = lock.importers["apps/api"]
        if (apiImporter === undefined) {
          throw new Error("api importer is missing")
        }
        const dependencies = apiImporter.dependencies as Record<
          string,
          Record<string, string>
        >
        const otherEntry = dependencies["@scope/other"]
        if (otherEntry === undefined) {
          throw new Error("other importer entry is missing")
        }
        otherEntry.version = "1.0.1"
        writeLock(fixture, lock)
      },
    },
    {
      name: "unrelated transitive lockfile edit",
      message: "unrelated transitive lockfile edit",
      edit: (fixture) => {
        const lock = readLock(fixture)
        lock.packages["@scope/other@1.0.0"] = {
          resolution: { integrity: "sha512-test" },
        }
        writeLock(fixture, lock)
      },
    },
    {
      name: "unapproved allowBuilds change",
      message: "allowBuilds",
      edit: (fixture) =>
        fixture.write(
          "pnpm-workspace.yaml",
          "packages:\n  - apps/*\n  - packages/*\nstrictPeerDependencies: true\nallowBuilds:\n  esbuild: true\n",
        ),
    },
    {
      name: "unapproved minimumReleaseAgeExclude change",
      message: "minimumReleaseAgeExclude",
      edit: (fixture) =>
        fixture.write(
          "pnpm-workspace.yaml",
          "packages:\n  - apps/*\n  - packages/*\nstrictPeerDependencies: true\nallowBuilds:\n  esbuild: false\nminimumReleaseAgeExclude:\n  - '@scope/lib'\n",
        ),
    },
    {
      name: "unapproved packageManager change",
      edit: (fixture) =>
        editManifest(fixture, "package.json", (manifest) => {
          manifest.packageManager = "pnpm@12.0.0"
        }),
    },
    {
      name: "unapproved overrides change",
      edit: (fixture) =>
        editManifest(fixture, "package.json", (manifest) => {
          manifest.overrides = { yaml: "2.9.1" }
        }),
    },
  ]

  it.each(rejectedChanges)(
    "rejects $name",
    ({ edit, allowed, webDependencies, message }) => {
      withDepsFixture(
        (fixture) => {
          edit(fixture)
          const result = runGuard("check-deps.ts", fixture.dir, fixture.base)
          expectGuardStatus(result, 1)
          if (message !== undefined) {
            expect(result.stderr).toContain(message)
          }
        },
        allowed,
        webDependencies,
      )
    },
  )
})
