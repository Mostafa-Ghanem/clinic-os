import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { isDeepStrictEqual } from "node:util"
import { parse } from "yaml"

const sections = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const
const exactVersion =
  /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const workspaceEdges: Readonly<Record<string, readonly string[]>> = {
  "apps/web": ["@clinic-os/shared", "@clinic-os/i18n", "@clinic-os/ui"],
  "apps/api": ["@clinic-os/shared", "@clinic-os/db"],
  "packages/ui": ["@clinic-os/i18n"],
}

interface Packet {
  id?: unknown
  allowed_new_deps?: unknown
  files_allowed?: unknown
}

type ObjectRecord = Record<string, unknown>
type DependencySection = (typeof sections)[number]
type ManifestChange = {
  readonly path: string
  readonly before: ObjectRecord
  readonly after: ObjectRecord
}

function object(value: unknown): ObjectRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as ObjectRecord)
    : undefined
}

function git(args: readonly string[]): string {
  return execFileSync("git", [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function baseFile(base: string, path: string): string | undefined {
  try {
    return git(["show", `${base}:${path}`])
  } catch {
    return undefined
  }
}

function changedPaths(base: string): Set<string> {
  const diff = git(["diff", "--name-only", "-z", "--no-renames", base, "--"])
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"])
  return new Set(`${diff}${untracked}`.split("\0").filter(Boolean))
}

function manifest(text: string | undefined, path: string): ObjectRecord {
  const value = text === undefined ? {} : object(JSON.parse(text) as unknown)
  if (value === undefined) {
    throw new Error(`${path} must contain a JSON object`)
  }
  return value
}

function dependencies(
  value: ObjectRecord,
  section: DependencySection,
): Map<string, string> {
  const sectionValue = value[section]
  if (sectionValue === undefined) {
    return new Map()
  }
  const entries = object(sectionValue)
  if (entries === undefined) {
    throw new Error(`${section} must be an object`)
  }
  const result = new Map<string, string>()
  for (const [name, specifier] of Object.entries(entries)) {
    if (typeof specifier !== "string") {
      throw new Error(`${section}.${name} must have a string specifier`)
    }
    result.set(name, specifier)
  }
  return result
}

function approvals(value: unknown): string[] {
  if (value === undefined) {
    return []
  }
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(
      "allowed_new_deps must be an array of exact name@specifier pins",
    )
  }
  const result = value
  if (
    result.some((item) => {
      const separator = item.lastIndexOf("@")
      return separator < 1 || separator === item.length - 1
    }) ||
    new Set(result).size !== result.length
  ) {
    throw new Error("allowed_new_deps contains an invalid or duplicate pin")
  }
  return result
}

function approved(
  pins: readonly string[],
  name: string,
  specifier: string,
): boolean {
  return pins.some((pin) => {
    const separator = pin.lastIndexOf("@")
    return (
      pin.slice(0, separator) === name && pin.slice(separator + 1) === specifier
    )
  })
}

function allowedPath(packet: Packet, path: string): boolean {
  return (
    Array.isArray(packet.files_allowed) && packet.files_allowed.includes(path)
  )
}

function checkDependency(
  path: string,
  section: DependencySection,
  name: string,
  before: string | undefined,
  after: string | undefined,
  pins: readonly string[],
): void {
  if (
    before !== undefined &&
    before !== after &&
    !approved(pins, name, before)
  ) {
    throw new Error(`unapproved dependency removal: ${name}@${before}`)
  }
  if (after === undefined || after === before) {
    return
  }
  const source = path.endsWith("/package.json")
    ? path.slice(0, -"/package.json".length)
    : "."
  if (
    after === "workspace:*" &&
    workspaceEdges[source]?.includes(name) === true
  ) {
    return
  }
  if (exactVersion.test(after) && approved(pins, name, after)) {
    return
  }
  throw new Error(`unapproved ${section} change in ${path}: ${name}@${after}`)
}

function lockImporterEntries(
  importer: unknown,
  name: string,
): Map<string, unknown> {
  const source = object(importer) ?? {}
  const result = new Map<string, unknown>()
  for (const section of sections) {
    const value = source[section]
    if (value === undefined) {
      continue
    }
    const entries = object(value)
    if (entries === undefined) {
      throw new Error(`lockfile importer ${name}.${section} must be an object`)
    }
    for (const [dependency, entry] of Object.entries(entries)) {
      result.set(`${section}\0${dependency}`, entry)
    }
  }
  return result
}

function lockSpecifier(
  importer: unknown,
  importerName: string,
  section: DependencySection,
  name: string,
): string | undefined {
  const entries = object(object(importer)?.[section])
  const raw = entries?.[name]
  if (raw === undefined) {
    return undefined
  }
  const specifier = object(raw)?.specifier
  if (typeof specifier !== "string") {
    throw new Error(
      `lockfile importer ${importerName}.${section}.${name} has no specifier`,
    )
  }
  return specifier
}

function lockDocument(
  text: string | undefined,
  label: string,
): ObjectRecord | undefined {
  if (text === undefined) {
    return undefined
  }
  const value = object(parse(text))
  if (value === undefined) {
    throw new Error(`${label} must be a YAML object`)
  }
  return value
}

function checkWorkspace(
  packet: Packet,
  base: string,
  paths: ReadonlySet<string>,
): void {
  if (!paths.has("pnpm-workspace.yaml")) {
    return
  }
  const before =
    lockDocument(baseFile(base, "pnpm-workspace.yaml"), "base workspace") ?? {}
  const after =
    lockDocument(
      existsSync("pnpm-workspace.yaml")
        ? readFileSync("pnpm-workspace.yaml", "utf8")
        : undefined,
      "pnpm-workspace.yaml",
    ) ?? {}
  const rootSetup =
    packet.id === "T0-01" && allowedPath(packet, "pnpm-workspace.yaml")
  const setupValues: Readonly<Record<string, unknown>> = {
    packages: ["apps/*", "packages/*"],
    strictPeerDependencies: true,
  }
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isDeepStrictEqual(before[key], after[key])) {
      continue
    }
    if (
      !(
        rootSetup &&
        Object.hasOwn(setupValues, key) &&
        isDeepStrictEqual(after[key], setupValues[key])
      )
    ) {
      throw new Error(`unapproved pnpm-workspace.yaml option change: ${key}`)
    }
  }
}

function checkLockfile(
  packet: Packet,
  base: string,
  paths: ReadonlySet<string>,
  changes: readonly ManifestChange[],
  expected: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const beforeText = baseFile(base, "pnpm-lock.yaml")
  const afterText = existsSync("pnpm-lock.yaml")
    ? readFileSync("pnpm-lock.yaml", "utf8")
    : undefined
  if (
    beforeText === undefined &&
    afterText !== undefined &&
    packet.id !== "T0-01a"
  ) {
    throw new Error("unapproved root lockfile creation")
  }
  if (beforeText !== undefined && afterText === undefined) {
    throw new Error("root lockfile was removed")
  }
  if (beforeText === undefined || afterText === undefined) {
    return
  }
  if (!paths.has("pnpm-lock.yaml") && changes.length === 0) {
    return
  }

  const before = lockDocument(beforeText, "base lockfile") ?? {}
  const after = lockDocument(afterText, "pnpm-lock.yaml") ?? {}
  const approvedDirectChange = [...expected.values()].some(
    (entries) => entries.size > 0,
  )
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (["packages", "snapshots"].includes(key)) {
      if (
        !isDeepStrictEqual(before[key], after[key]) &&
        !approvedDirectChange
      ) {
        throw new Error(`unrelated transitive lockfile edit: ${key}`)
      }
      continue
    }
    if (key === "importers") {
      continue
    }
    if (!isDeepStrictEqual(before[key], after[key])) {
      throw new Error(`unapproved lockfile option change: ${key}`)
    }
  }

  const oldImporters = object(before.importers) ?? {}
  const newImporters = object(after.importers) ?? {}
  for (const importer of new Set([
    ...Object.keys(oldImporters),
    ...Object.keys(newImporters),
  ])) {
    const oldEntries = lockImporterEntries(oldImporters[importer], importer)
    const newEntries = lockImporterEntries(newImporters[importer], importer)
    for (const key of new Set([...oldEntries.keys(), ...newEntries.keys()])) {
      if (
        !isDeepStrictEqual(oldEntries.get(key), newEntries.get(key)) &&
        !expected.get(importer)?.has(key)
      ) {
        throw new Error(
          `unrelated lockfile importer edit: ${importer}.${key.replace("\0", ".")}`,
        )
      }
    }
  }

  for (const change of changes) {
    const importer =
      change.path === "package.json"
        ? "."
        : change.path.slice(0, -"/package.json".length)
    for (const section of sections) {
      const oldDeps = dependencies(change.before, section)
      const newDeps = dependencies(change.after, section)
      for (const name of new Set([...oldDeps.keys(), ...newDeps.keys()])) {
        const oldSpecifier = oldDeps.get(name)
        const newSpecifier = newDeps.get(name)
        if (oldSpecifier !== newSpecifier) {
          if (
            lockSpecifier(oldImporters[importer], importer, section, name) !==
              oldSpecifier ||
            lockSpecifier(newImporters[importer], importer, section, name) !==
              newSpecifier
          ) {
            throw new Error(
              `lockfile importer does not match ${change.path} ${section}.${name}`,
            )
          }
        }
      }
    }
  }
}

function main(args: readonly string[]): number {
  if (args.length !== 2) {
    process.stderr.write("Usage: pnpm check-deps <packet-path> <base-ref>\n")
    return 2
  }
  try {
    const packetText = readFileSync(args[0] ?? "", "utf8")
    const packet = object(parse(packetText)) as Packet | undefined
    const baseRef = args[1]
    if (packet === undefined || baseRef === undefined) {
      throw new Error("packet YAML object and base ref are required")
    }
    const base = git([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${baseRef}^{commit}`,
    ]).trim()
    const paths = changedPaths(base)
    const pins = approvals(packet.allowed_new_deps)
    const expected = new Map<string, Set<string>>()
    const changes: ManifestChange[] = []

    for (const path of paths) {
      if (path !== "package.json" && !path.endsWith("/package.json")) {
        continue
      }
      const before = manifest(baseFile(base, path), `base ${path}`)
      const after = manifest(
        existsSync(path) ? readFileSync(path, "utf8") : undefined,
        path,
      )
      changes.push({ path, before, after })
      const importer =
        path === "package.json" ? "." : path.slice(0, -"/package.json".length)
      const importerChanges = expected.get(importer) ?? new Set<string>()
      for (const section of sections) {
        const oldDeps = dependencies(before, section)
        const newDeps = dependencies(after, section)
        for (const name of new Set([...oldDeps.keys(), ...newDeps.keys()])) {
          const oldSpecifier = oldDeps.get(name)
          const newSpecifier = newDeps.get(name)
          if (oldSpecifier !== newSpecifier) {
            checkDependency(
              path,
              section,
              name,
              oldSpecifier,
              newSpecifier,
              pins,
            )
            importerChanges.add(`${section}\0${name}`)
          }
        }
      }
      expected.set(importer, importerChanges)
      if (path === "package.json") {
        for (const field of ["packageManager", "overrides"]) {
          if (isDeepStrictEqual(before[field], after[field])) {
            continue
          }
          const setupApproval =
            field === "packageManager" &&
            packet.id === "T0-01" &&
            allowedPath(packet, path) &&
            after.packageManager === "pnpm@11.17.0"
          if (!setupApproval) {
            throw new Error(`unapproved package.json ${field} change`)
          }
        }
      }
    }

    checkWorkspace(packet, base, paths)
    checkLockfile(packet, base, paths, changes, expected)
    process.stdout.write("DEPS PASS\n")
    return 0
  } catch (error) {
    process.stderr.write(
      `DEPS ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return 1
  }
}

process.exitCode = main(process.argv.slice(2))
