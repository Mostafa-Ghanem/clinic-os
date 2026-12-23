import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { parse } from "yaml"

interface Packet {
  files_allowed?: unknown
  files_readonly?: unknown
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function git(args: readonly string[]): string {
  return execFileSync("git", [...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  })
}

function packetPaths(value: unknown, field: string): string[] {
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === "string")
  ) {
    throw new Error(`${field} must be an array of paths`)
  }
  return value
}

function validPath(value: string): boolean {
  return (
    value.length > 0 &&
    !value.startsWith("/") &&
    !/^[A-Za-z]:/.test(value) &&
    !value.includes("\\") &&
    !/[\0\r\n]/.test(value) &&
    !["*", "?", "[", "]", "{", "}"].some((character) =>
      value.includes(character),
    ) &&
    value
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== "..")
  )
}

function changedPaths(baseSha: string): Set<string> {
  const committed = git([
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    baseSha,
    "--",
  ])
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"])
  return new Set(`${committed}${untracked}`.split("\0").filter(Boolean))
}

function main(args: readonly string[]): number {
  if (args.length !== 2) {
    process.stderr.write("Usage: pnpm check-scope <packet-path> <base-ref>\n")
    return 2
  }

  try {
    const [packetPath, baseRef] = args
    if (packetPath === undefined || baseRef === undefined) {
      throw new Error("packet path and base ref are required")
    }
    const packet = record(parse(readFileSync(packetPath, "utf8"))) as
      | Packet
      | undefined
    if (packet === undefined) {
      throw new Error("packet must be a YAML object")
    }
    const allowed = packetPaths(packet.files_allowed, "files_allowed")
    const readOnly = packetPaths(packet.files_readonly, "files_readonly")
    const seen = new Map<string, string>()
    for (const path of [...allowed, ...readOnly]) {
      if (!validPath(path)) {
        throw new Error(`invalid repository path: ${path}`)
      }
      const key = path.toLocaleLowerCase("en-US")
      const previous = seen.get(key)
      if (previous !== undefined) {
        throw new Error(
          previous === path
            ? `duplicate path: ${path}`
            : `Windows case alias: ${previous} and ${path}`,
        )
      }
      seen.set(key, path)
    }

    const baseSha = git([
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${baseRef}^{commit}`,
    ]).trim()
    const allowSet = new Set(allowed)
    const readOnlySet = new Set(readOnly)
    const rejected = [...changedPaths(baseSha)].filter(
      (path) => !allowSet.has(path) || readOnlySet.has(path),
    )
    if (rejected.length > 0) {
      for (const path of rejected) {
        process.stderr.write(`${path}\n`)
      }
      return 1
    }
    process.stdout.write("SCOPE PASS\n")
    return 0
  } catch (error) {
    process.stderr.write(
      `SCOPE ERROR: ${error instanceof Error ? error.message : String(error)}\n`,
    )
    return 1
  }
}

process.exitCode = main(process.argv.slice(2))
