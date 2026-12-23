import { AppError } from "../../lib/http.ts"

export const STORAGE_CAPACITY_BYTES = 64 * 1024 * 1024

const OBJECT_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

// Private, byte-based object store. Callers never receive a URL.
export interface PrivateStorage {
  put(key: string, bytes: Uint8Array): Promise<void>
  get(key: string): Promise<Uint8Array | undefined>
  remove(key: string): Promise<void>
}

export interface FakeStorageOptions {
  readonly capacityBytes?: number | undefined
}

export class StorageKeyExistsError extends Error {
  constructor() {
    super("Storage key already exists")
    this.name = "StorageKeyExistsError"
  }
}

function assertObjectKey(key: string): void {
  if (!OBJECT_KEY_PATTERN.test(key)) {
    throw new Error("Invalid storage object key")
  }
}

// Process-scoped and volatile. Stored bytes are copies, so neither the
// caller's input nor a returned buffer can change what is stored.
export function createFakePrivateStorage(
  options: FakeStorageOptions = {},
): PrivateStorage & { usedBytes(): number } {
  const capacity = options.capacityBytes ?? STORAGE_CAPACITY_BYTES
  const objects = new Map<string, Uint8Array>()
  let used = 0

  return {
    async put(key, bytes) {
      assertObjectKey(key)
      if (objects.has(key)) {
        throw new StorageKeyExistsError()
      }
      if (used + bytes.byteLength > capacity) {
        throw new AppError("RATE_LIMITED")
      }
      objects.set(key, new Uint8Array(bytes))
      used += bytes.byteLength
    },

    async get(key) {
      assertObjectKey(key)
      const stored = objects.get(key)
      return stored === undefined ? undefined : new Uint8Array(stored)
    },

    async remove(key) {
      assertObjectKey(key)
      const stored = objects.get(key)
      if (stored === undefined) {
        return
      }
      objects.delete(key)
      used -= stored.byteLength
    },

    usedBytes() {
      return used
    },
  }
}
