import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, describe, expect, it } from "vitest"
import {
  createPnpmInvocation,
  runVerification,
  type VerifyInvocation,
} from "./verify.ts"

const npmExecPathKey = "npm_execpath"

function write(root: string, path: string, content: string): void {
  const target = join(root, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}

function withRoot(
  files: Readonly<Record<string, string>>,
  action: (root: string) => void,
): void {
  const parent = resolve(".turbo")
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(join(parent, "verify-"))
  try {
    for (const [path, content] of Object.entries(files)) {
      write(root, path, content)
    }
    action(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function scriptPath(): string {
  return fileURLToPath(new URL("./verify.ts", import.meta.url))
}

function depcruise(args: readonly string[]): ReturnType<typeof spawnSync> {
  const command = createPnpmInvocation(
    [
      "exec",
      "depcruise",
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "err-long",
      ...args,
    ],
    {
      platform: process.platform,
      npmExecPath: process.env[npmExecPathKey] ?? "",
    },
  )
  return spawnSync(command.executable, [...command.args], {
    cwd: process.cwd(),
    encoding: "utf8",
  })
}

describe("verify command runner", () => {
  it.each([{ args: [] }, { args: ["--all"] }])(
    "runs all checks serially for $args",
    ({ args }) => {
      withRoot(
        {
          "apps/web/src/main.tsx": "export const web = true\n",
          "packages/i18n/src/index.ts": "export const locale = 'ar'\n",
          "packages/shared/src/service.ts": "export const service = true\n",
        },
        (root) => {
          const calls: VerifyInvocation[] = []
          const status = runVerification(args, {
            root,
            runCommand: (command) => {
              calls.push(command)
              return 0
            },
            write: () => undefined,
          })
          expect(status).toBe(0)
          expect(calls.map(({ label }) => label)).toEqual([
            "pnpm typecheck",
            "pnpm lint",
            "pnpm exec depcruise --config .dependency-cruiser.cjs --output-type err-long apps/web/src packages/i18n/src packages/shared/src",
            "pnpm build",
            "pnpm test",
            "pnpm test --coverage.enabled --coverage.provider=v8 --coverage.include=packages/shared/src/**/*.{ts,tsx} --coverage.exclude=**/*.{test,spec}.{ts,tsx} --coverage.exclude=**/*.d.ts --coverage.thresholds.perFile --coverage.thresholds.lines=80 --coverage.thresholds.functions=80 --coverage.thresholds.statements=80 --coverage.thresholds.branches=80",
          ])
        },
      )
    },
  )

  it("returns exit 2 for unknown arguments", () => {
    withRoot({}, (root) => {
      const result = spawnSync(
        process.execPath,
        ["--experimental-strip-types", scriptPath(), "--unknown"],
        { cwd: root, encoding: "utf8" },
      )
      expect(result.status).toBe(2)
      expect(result.stdout).toContain("Usage: pnpm verify [--all]")
    })
  })

  it("propagates a lint failure and stops", () => {
    withRoot({}, (root) => {
      const calls: string[] = []
      const status = runVerification([], {
        root,
        runCommand: ({ label }) => {
          calls.push(label)
          return label === "pnpm lint" ? 3 : 0
        },
        write: () => undefined,
      })
      expect(status).toBe(3)
      expect(calls).toEqual(["pnpm typecheck", "pnpm lint"])
    })
  })

  it("skips boundaries and shared coverage when their source trees are absent", () => {
    withRoot({}, (root) => {
      const calls: string[] = []
      const messages: string[] = []
      expect(
        runVerification([], {
          root,
          runCommand: ({ label }) => {
            calls.push(label)
            return 0
          },
          write: (message) => messages.push(message),
        }),
      ).toBe(0)
      expect(calls).toEqual([
        "pnpm typecheck",
        "pnpm lint",
        "pnpm build",
        "pnpm test",
      ])
      expect(messages).toContain(
        "No workspace source directories found; skipping dependency boundaries.",
      )
      expect(messages).toContain(
        "No shared production TypeScript source found; skipping shared coverage.",
      )
    })
  })

  it("selects portable pnpm launchers without a shell string", () => {
    const script = "C:\\tools\\pnpm.cjs"
    const js = createPnpmInvocation(["typecheck"], {
      platform: "win32",
      npmExecPath: script,
    })
    expect(js.executable).toBe(process.execPath)
    expect(js.args).toEqual([script, "typecheck"])
    const windows = createPnpmInvocation(["lint"], {
      platform: "win32",
      npmExecPath: "",
    })
    expect(windows).toMatchObject({
      executable: "cmd.exe",
      args: ["/d", "/s", "/c", "pnpm", "lint"],
    })
    const unix = createPnpmInvocation(["build"], {
      platform: "linux",
      npmExecPath: "",
    })
    expect(unix).toMatchObject({ executable: "pnpm", args: ["build"] })
  })
})

describe("dependency-cruiser boundaries", () => {
  const root = process.cwd()
  const suffix = Math.random().toString(36).slice(2, 10)
  const sampleDir = join(root, "apps", "web", "src", `__verify_${suffix}`)
  const dbPackage = join(root, "packages", "db")
  const dbSource = join(dbPackage, "src")
  const dbIndex = join(dbSource, "index.ts")
  const dbAlias = join(root, "apps", "web", "node_modules", "@clinic-os", "db")
  const madeDb = !existsSync(dbPackage)
  const madeDbSource = !existsSync(dbSource)
  const madeDbIndex = !existsSync(dbIndex)
  const madeDbAlias = !existsSync(dbAlias)

  const cleanupDbFixtures = (): void => {
    if (madeDbAlias) {
      rmSync(dbAlias, { recursive: true, force: true })
    }
    if (madeDb) {
      rmSync(dbPackage, { recursive: true, force: true })
    } else if (madeDbSource) {
      rmSync(dbSource, { recursive: true, force: true })
    } else if (madeDbIndex) {
      rmSync(dbIndex, { force: true })
    }
  }

  afterAll(() => {
    rmSync(sampleDir, { recursive: true, force: true })
    cleanupDbFixtures()
  })

  it("allows web-to-shared alias and relative imports", () => {
    mkdirSync(sampleDir, { recursive: true })
    writeFileSync(
      join(sampleDir, "allowed-alias.ts"),
      'export { idSchema } from "@clinic-os/shared/base"\n',
    )
    writeFileSync(
      join(sampleDir, "allowed-relative.ts"),
      'export { moneySchema } from "../../../../packages/shared/src/base.ts"\n',
    )
    const result = depcruise([
      `apps/web/src/__verify_${suffix}/allowed-alias.ts`,
      `apps/web/src/__verify_${suffix}/allowed-relative.ts`,
    ])
    expect(result.status).toBe(0)
  })

  it("rejects web-to-db aliases and relative imports plus routes-to-repo", () => {
    try {
      mkdirSync(dbSource, { recursive: true })
      if (madeDb) {
        writeFileSync(
          join(dbPackage, "package.json"),
          JSON.stringify({
            name: "@clinic-os/db",
            type: "module",
            exports: { "./*": "./src/*.ts" },
          }),
        )
      }
      if (madeDbIndex) {
        writeFileSync(dbIndex, "export const db = true\n")
      }
      if (madeDbAlias) {
        mkdirSync(dirname(dbAlias), { recursive: true })
        symlinkSync(
          dbPackage,
          dbAlias,
          process.platform === "win32" ? "junction" : "dir",
        )
      }
      mkdirSync(sampleDir, { recursive: true })
      writeFileSync(
        join(sampleDir, "forbidden-alias.ts"),
        'export { db } from "@clinic-os/db/index"\n',
      )
      writeFileSync(
        join(sampleDir, "forbidden-relative.ts"),
        'export { db } from "../../../../packages/db/src/index.ts"\n',
      )
      writeFileSync(
        join(sampleDir, "routes.ts"),
        'import "./repo.ts"\nimport "./invite-repo.ts"\n',
      )
      writeFileSync(join(sampleDir, "repo.ts"), "export const repo = true\n")
      writeFileSync(
        join(sampleDir, "invite-repo.ts"),
        "export const inviteRepo = true\n",
      )
      const result = depcruise([
        `apps/web/src/__verify_${suffix}/forbidden-alias.ts`,
        `apps/web/src/__verify_${suffix}/forbidden-relative.ts`,
        `apps/web/src/__verify_${suffix}/routes.ts`,
      ])
      expect(result.status).not.toBe(0)
      expect(`${result.stdout}${result.stderr}`).toContain(
        "web-cannot-import-api-or-db",
      )
      expect(`${result.stdout}${result.stderr}`).toContain(
        "routes-cannot-import-repositories",
      )
      expect(`${result.stdout}${result.stderr}`).toContain("invite-repo.ts")
    } finally {
      rmSync(sampleDir, { recursive: true, force: true })
      cleanupDbFixtures()
    }
  })
})
