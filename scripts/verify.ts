import { spawnSync } from "node:child_process"
import { readdirSync, statSync } from "node:fs"
import { extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

export interface VerifyInvocation {
  readonly label: string
  readonly executable: string
  readonly args: readonly string[]
}

export interface VerifyOptions {
  readonly root?: string
  readonly platform?: NodeJS.Platform
  readonly npmExecPath?: string
  readonly runCommand?: (invocation: VerifyInvocation, cwd: string) => number
  readonly write?: (message: string) => void
}

export function createPnpmInvocation(
  args: readonly string[],
  options: VerifyOptions,
): VerifyInvocation {
  const platform = options.platform ?? process.platform
  const npmExecPathKey = "npm_execpath"
  const npmExecPath = options.npmExecPath ?? process.env[npmExecPathKey]
  const label = `pnpm ${args.join(" ")}`
  if (npmExecPath !== undefined && /\.(?:c|m)?js$/i.test(npmExecPath)) {
    return { label, executable: process.execPath, args: [npmExecPath, ...args] }
  }
  if (platform === "win32") {
    return {
      label,
      executable: "cmd.exe",
      args: ["/d", "/s", "/c", "pnpm", ...args],
    }
  }
  return { label, executable: "pnpm", args }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function sourceDirs(root: string): string[] {
  const result: string[] = []
  for (const workspace of ["apps", "packages"]) {
    const directory = join(root, workspace)
    if (!isDirectory(directory)) {
      continue
    }
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const source = join(directory, entry.name, "src")
      if (entry.isDirectory() && isDirectory(source)) {
        result.push(relative(root, source).split(sep).join("/"))
      }
    }
  }
  return result.sort()
}

function hasSharedProductionSource(root: string): boolean {
  const source = join(root, "packages", "shared", "src")
  if (!isDirectory(source)) {
    return false
  }
  const visit = (directory: string): boolean =>
    readdirSync(directory, { withFileTypes: true }).some((entry) => {
      const path = join(directory, entry.name)
      if (entry.isDirectory() && isDirectory(path)) {
        return visit(path)
      }
      return (
        entry.isFile() &&
        [".ts", ".tsx"].includes(extname(entry.name)) &&
        !/\.(?:test|spec)\.(?:ts|tsx)$/.test(entry.name) &&
        !entry.name.endsWith(".d.ts")
      )
    })
  return visit(source)
}

function execute(invocation: VerifyInvocation, cwd: string): number {
  const result = spawnSync(invocation.executable, [...invocation.args], {
    cwd,
    stdio: "inherit",
  })
  return result.status ?? 1
}

export function runVerification(
  args: readonly string[] = [],
  options: VerifyOptions = {},
): number {
  const write =
    options.write ?? ((message) => process.stdout.write(`${message}\n`))
  if (args.length > 1 || (args.length === 1 && args[0] !== "--all")) {
    write("Usage: pnpm verify [--all]")
    return 2
  }

  const root = resolve(options.root ?? process.cwd())
  const runCommand = options.runCommand ?? execute
  const commands: string[][] = [["typecheck"], ["lint"]]
  const sources = sourceDirs(root)
  if (sources.length > 0) {
    commands.push([
      "exec",
      "depcruise",
      "--config",
      ".dependency-cruiser.cjs",
      "--output-type",
      "err-long",
      ...sources,
    ])
  } else {
    write(
      "No workspace source directories found; skipping dependency boundaries.",
    )
  }
  commands.push(["build"], ["test"])
  if (hasSharedProductionSource(root)) {
    commands.push([
      "test",
      "--coverage.enabled",
      "--coverage.provider=v8",
      "--coverage.include=packages/shared/src/**/*.{ts,tsx}",
      "--coverage.exclude=**/*.{test,spec}.{ts,tsx}",
      "--coverage.exclude=**/*.d.ts",
      "--coverage.thresholds.perFile",
      "--coverage.thresholds.lines=80",
      "--coverage.thresholds.functions=80",
      "--coverage.thresholds.statements=80",
      "--coverage.thresholds.branches=80",
    ])
  } else {
    write(
      "No shared production TypeScript source found; skipping shared coverage.",
    )
  }

  for (const argsForCommand of commands) {
    const command = createPnpmInvocation(argsForCommand, options)
    write(`Running ${command.label}`)
    const status = runCommand(command, root)
    write(`Exit ${status}`)
    if (status !== 0) {
      return status
    }
  }
  return 0
}

function main(): void {
  process.exitCode = runVerification(process.argv.slice(2))
}

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
}
