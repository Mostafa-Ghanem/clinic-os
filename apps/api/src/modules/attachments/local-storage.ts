import { constants as fsConstants, type Stats } from "node:fs"
import {
  access,
  type FileHandle,
  lstat,
  open,
  realpath,
  unlink,
} from "node:fs/promises"
import { isAbsolute, join, parse, sep } from "node:path"
import { MAX_ATTACHMENT_SIZE_BYTES } from "@clinic-os/shared/patient-records"
import { type PrivateStorage, StorageKeyExistsError } from "./storage.ts"

const POSIX = process.platform !== "win32"
const NOFOLLOW = POSIX ? fsConstants.O_NOFOLLOW : 0
const OBJECT_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const RESERVED_SEGMENTS = new Set(["public", "dist"])

export interface LocalStorageOptions {
  readonly root: string
  // Directories that must not contain or equal the attachment root (for example the web root).
  readonly reservedRoots?: readonly string[]
  readonly maxBytes?: number
}

// Startup message names the setting, never the path.
function reject(): never {
  throw new Error(
    "CLINIC_ATTACHMENT_ROOT must be an existing private directory outside the web root",
  )
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code === code
    : false
}

function normalize(path: string): string {
  return POSIX ? path : path.toLowerCase()
}

function assertKey(key: string): string {
  if (!OBJECT_KEY_PATTERN.test(key)) {
    throw new Error("Invalid storage object key")
  }
  return key
}

// Checks the configured directory once at startup and returns its real path.
async function checkedRoot(
  configured: string,
  reservedRoots: readonly string[],
): Promise<string> {
  if (!isAbsolute(configured)) reject()
  let entry: Stats
  try {
    entry = await lstat(configured)
  } catch {
    reject()
  }
  // lstat does not follow links: a symlink or junction is not a directory here.
  if (!entry.isDirectory()) reject()

  const real = await realpath(configured)
  if (parse(real).root === real) reject()
  for (const reserved of reservedRoots) {
    const reservedReal = await realpath(reserved).catch(() => undefined)
    if (reservedReal === undefined) continue
    const target = normalize(real)
    const base = normalize(reservedReal)
    if (target === base || target.startsWith(`${base}${sep}`)) reject()
  }
  if (
    real
      .split(sep)
      .some((segment) => RESERVED_SEGMENTS.has(segment.toLowerCase()))
  ) {
    reject()
  }

  if (POSIX) {
    if ((entry.mode & 0o077) !== 0) reject()
    if (
      typeof process.getuid === "function" &&
      entry.uid !== process.getuid()
    ) {
      reject()
    }
  }
  try {
    await access(real, fsConstants.R_OK | fsConstants.W_OK | fsConstants.X_OK)
  } catch {
    reject()
  }
  return real
}

// Returns undefined when absent. Anything that is not a regular file is an error.
async function regularEntry(target: string): Promise<Stats | undefined> {
  try {
    const entry = await lstat(target)
    if (!entry.isFile()) throw new Error("Unsafe storage object")
    return entry
  } catch (error) {
    if (isCode(error, "ENOENT")) return undefined
    throw error
  }
}

async function syncIfSupported(handle: FileHandle): Promise<void> {
  try {
    await handle.sync()
  } catch (error) {
    if (!["EINVAL", "EPERM", "ENOTSUP"].some((code) => isCode(error, code))) {
      throw error
    }
  }
}

// Persistent private object store: one file per server-generated UUIDv7 key.
export async function openLocalPrivateStorage(
  options: LocalStorageOptions,
): Promise<PrivateStorage> {
  const root = await checkedRoot(options.root, options.reservedRoots ?? [])
  const maxBytes = options.maxBytes ?? MAX_ATTACHMENT_SIZE_BYTES

  return {
    async put(key, bytes) {
      const target = join(root, assertKey(key))
      if (bytes.byteLength > maxBytes) {
        throw new Error("Attachment exceeds the storage limit")
      }
      let handle: FileHandle
      try {
        handle = await open(
          target,
          fsConstants.O_WRONLY |
            fsConstants.O_CREAT |
            fsConstants.O_EXCL |
            NOFOLLOW,
          0o600,
        )
      } catch (error) {
        if (isCode(error, "EEXIST")) throw new StorageKeyExistsError()
        throw error
      }
      // O_EXCL made this file ours, so only this call removes it on failure.
      let written = false
      try {
        await handle.writeFile(bytes)
        await syncIfSupported(handle)
        written = true
      } finally {
        await handle.close()
        if (!written) await unlink(target).catch(() => undefined)
      }
    },

    async get(key) {
      const target = join(root, assertKey(key))
      const entry = await regularEntry(target)
      if (entry === undefined) return undefined
      if (entry.size > maxBytes) throw new Error("Storage object is too large")
      let handle: FileHandle
      try {
        handle = await open(target, fsConstants.O_RDONLY | NOFOLLOW)
      } catch (error) {
        if (isCode(error, "ENOENT")) return undefined
        throw error
      }
      try {
        const stats = await handle.stat()
        if (!stats.isFile() || stats.size > maxBytes) {
          throw new Error("Unsafe storage object")
        }
        const buffer = Buffer.alloc(stats.size)
        let offset = 0
        while (offset < stats.size) {
          const { bytesRead } = await handle.read(
            buffer,
            offset,
            stats.size - offset,
            offset,
          )
          if (bytesRead === 0) break
          offset += bytesRead
        }
        return new Uint8Array(buffer.subarray(0, offset))
      } finally {
        await handle.close()
      }
    },

    async remove(key) {
      const target = join(root, assertKey(key))
      const entry = await regularEntry(target)
      if (entry === undefined) return
      await unlink(target).catch((error: unknown) => {
        if (!isCode(error, "ENOENT")) throw error
      })
    },
  }
}
