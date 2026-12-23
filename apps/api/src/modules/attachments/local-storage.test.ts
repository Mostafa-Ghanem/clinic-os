import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, parse } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { openLocalPrivateStorage } from "./local-storage.ts"
import { StorageKeyExistsError } from "./storage.ts"

const KEY_A = "018f0f0f-0000-7000-8000-000000000001"
const KEY_B = "018f0f0f-0000-7000-8000-000000000002"
const POSIX = process.platform !== "win32"
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff])

let base: string

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "clinic-attach-"))
})

afterAll(async () => {
  await rm(base, { recursive: true, force: true })
})

async function newDir(name: string): Promise<string> {
  const dir = join(base, name)
  await mkdir(dir, { mode: 0o700 })
  if (POSIX) await chmod(dir, 0o700)
  return dir
}

describe("local private storage", () => {
  it("restores exact bytes after a restart and keeps removal durable", async () => {
    const root = await newDir("restart")
    const first = await openLocalPrivateStorage({ root })
    await first.put(KEY_A, PDF)

    const second = await openLocalPrivateStorage({ root })
    expect(await second.get(KEY_A)).toEqual(PDF)
    await second.remove(KEY_A)
    await second.remove(KEY_A)

    const third = await openLocalPrivateStorage({ root })
    expect(await third.get(KEY_A)).toBeUndefined()
  })

  it("keeps the original bytes when a duplicate key is written", async () => {
    const root = await newDir("duplicate")
    const storage = await openLocalPrivateStorage({ root })
    await storage.put(KEY_B, PDF)

    await expect(
      storage.put(KEY_B, Uint8Array.from([1, 2, 3])),
    ).rejects.toBeInstanceOf(StorageKeyExistsError)
    expect(await storage.get(KEY_B)).toEqual(PDF)
  })

  it("rejects a malformed key before any file system access", async () => {
    const root = await newDir("keys")
    const storage = await openLocalPrivateStorage({ root })

    await expect(storage.put("../escape", PDF)).rejects.toThrow(
      "Invalid storage object key",
    )
    await expect(storage.get("a/b")).rejects.toThrow(
      "Invalid storage object key",
    )
    await expect(storage.remove("..")).rejects.toThrow(
      "Invalid storage object key",
    )
    expect(await readdir(root)).toEqual([])
    expect(await readdir(base)).not.toContain("escape")
  })

  it.skipIf(!POSIX)(
    "refuses a symlink object without touching its target",
    async () => {
      const root = await newDir("symlink")
      const outside = join(base, "outside-symlink.bin")
      await writeFile(outside, "keep")
      await symlink(outside, join(root, KEY_A))
      const storage = await openLocalPrivateStorage({ root })

      await expect(storage.get(KEY_A)).rejects.toThrow("Unsafe storage object")
      await expect(storage.remove(KEY_A)).rejects.toThrow(
        "Unsafe storage object",
      )
      expect(await readFile(outside, "utf8")).toBe("keep")
    },
  )

  it("refuses a non-regular object", async () => {
    const root = await newDir("nonregular")
    await mkdir(join(root, KEY_B))
    const storage = await openLocalPrivateStorage({ root })

    await expect(storage.get(KEY_B)).rejects.toThrow("Unsafe storage object")
    await expect(storage.remove(KEY_B)).rejects.toThrow("Unsafe storage object")
  })

  it("bounds reads and writes by the configured cap", async () => {
    const root = await newDir("cap")
    const storage = await openLocalPrivateStorage({ root, maxBytes: 16 })
    await writeFile(join(root, KEY_A), Buffer.alloc(17))

    await expect(storage.get(KEY_A)).rejects.toThrow("too large")
    await expect(storage.put(KEY_B, Buffer.alloc(17))).rejects.toThrow(
      "storage limit",
    )
    expect(await readdir(root)).toEqual([KEY_A])
  })

  it("refuses startup for missing, relative, bare-root, web-root and public paths", async () => {
    const web = await newDir("web")
    const inside = join(web, "attachments")
    await mkdir(inside, { mode: 0o700 })
    const publicDir = join(await newDir("site"), "public", "attachments")
    await mkdir(publicDir, { recursive: true, mode: 0o700 })

    await expect(
      openLocalPrivateStorage({ root: join(base, "missing") }),
    ).rejects.toThrow("CLINIC_ATTACHMENT_ROOT")
    await expect(
      openLocalPrivateStorage({ root: "relative-root" }),
    ).rejects.toThrow("CLINIC_ATTACHMENT_ROOT")
    await expect(
      openLocalPrivateStorage({ root: parse(base).root }),
    ).rejects.toThrow("CLINIC_ATTACHMENT_ROOT")
    await expect(
      openLocalPrivateStorage({ root: inside, reservedRoots: [web] }),
    ).rejects.toThrow("CLINIC_ATTACHMENT_ROOT")
    await expect(openLocalPrivateStorage({ root: publicDir })).rejects.toThrow(
      "CLINIC_ATTACHMENT_ROOT",
    )
  })

  it.skipIf(!POSIX)("refuses a directory open to other users", async () => {
    const root = await newDir("insecure")
    await chmod(root, 0o755)

    await expect(openLocalPrivateStorage({ root })).rejects.toThrow(
      "CLINIC_ATTACHMENT_ROOT",
    )
  })

  it("accepts a separate private root outside the reserved directories", async () => {
    const web = await newDir("web-ok")
    const root = await newDir("private-ok")

    await expect(
      openLocalPrivateStorage({ root, reservedRoots: [web] }),
    ).resolves.toBeDefined()
  })
})
