// Authenticated encryption for backup files: AES-256-GCM with a key derived per
// file by HKDF-SHA256. The derivation covers a random salt and the file's name
// inside the archive, so a nonce is never reused and files cannot be swapped.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto"
import { createReadStream, createWriteStream } from "node:fs"
import { open } from "node:fs/promises"
import { type Readable, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"

const MAGIC = Buffer.from("CLNBKP02", "ascii")
const SALT_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES
const KEY_BYTES = 32

// The file is damaged, was changed, or was sealed with another key or name.
export class BackupAuthenticationError extends Error {
  constructor() {
    super("backup file failed authentication")
  }
}

export interface PlaintextDigest {
  readonly bytes: number
  readonly sha256: string
}

// Reads the archive key. Errors never echo the value.
export function parseBackupKey(raw: string | undefined): Buffer {
  const text = raw?.trim() ?? ""
  const key = Buffer.from(text, "base64")
  if (key.length !== KEY_BYTES || key.toString("base64") !== text) {
    throw new Error("CLINIC_BACKUP_KEY must be 32 random bytes in base64")
  }
  if (new Set(key).size < 16) {
    throw new Error("CLINIC_BACKUP_KEY is not random enough")
  }
  return key
}

function fileKey(key: Buffer, salt: Buffer, name: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", key, salt, `clinic-os/backup/v2:${name}`, KEY_BYTES),
  )
}

// Encrypts a stream into a new private file and returns the plaintext digest.
export async function sealStream(
  source: Readable,
  path: string,
  key: Buffer,
  name: string,
): Promise<PlaintextDigest> {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv("aes-256-gcm", fileKey(key, salt, name), iv)
  const hash = createHash("sha256")
  let bytes = 0
  await pipeline(
    source,
    async function* (chunks: AsyncIterable<Buffer>) {
      yield Buffer.concat([MAGIC, salt, iv])
      for await (const chunk of chunks) {
        hash.update(chunk)
        bytes += chunk.length
        yield cipher.update(chunk)
      }
      yield Buffer.concat([cipher.final(), cipher.getAuthTag()])
    },
    createWriteStream(path, { flags: "wx", mode: 0o600 }),
  )
  return { bytes, sha256: hash.digest("hex") }
}

async function readEnvelope(path: string) {
  const file = await open(path, "r")
  try {
    const { size } = await file.stat()
    if (size < HEADER_BYTES + TAG_BYTES) throw new BackupAuthenticationError()
    const header = Buffer.alloc(HEADER_BYTES)
    const tag = Buffer.alloc(TAG_BYTES)
    await file.read(header, 0, HEADER_BYTES, 0)
    await file.read(tag, 0, TAG_BYTES, size - TAG_BYTES)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new BackupAuthenticationError()
    }
    return {
      salt: header.subarray(MAGIC.length, MAGIC.length + SALT_BYTES),
      iv: header.subarray(MAGIC.length + SALT_BYTES),
      tag,
      bodyEnd: size - TAG_BYTES,
    }
  } finally {
    await file.close()
  }
}

// Decrypts into the sink. The sink receives bytes before the final tag check,
// so callers must verify the whole file first or discard the sink on failure.
export async function openSealed(
  path: string,
  key: Buffer,
  name: string,
  sink: Writable,
): Promise<PlaintextDigest> {
  const hash = createHash("sha256")
  let bytes = 0
  try {
    const { salt, iv, tag, bodyEnd } = await readEnvelope(path)
    const decipher = createDecipheriv(
      "aes-256-gcm",
      fileKey(key, salt, name),
      iv,
      { authTagLength: TAG_BYTES },
    )
    decipher.setAuthTag(tag)
    const finish = (): Buffer => {
      try {
        return decipher.final()
      } catch {
        throw new BackupAuthenticationError()
      }
    }
    const decrypt = async function* (chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        const plain = decipher.update(chunk)
        hash.update(plain)
        bytes += plain.length
        yield plain
      }
      yield finish()
    }
    if (bodyEnd === HEADER_BYTES) {
      finish()
      sink.end()
    } else {
      await pipeline(
        createReadStream(path, { start: HEADER_BYTES, end: bodyEnd - 1 }),
        decrypt,
        sink,
      )
    }
  } catch (error) {
    sink.destroy()
    throw error
  }
  return { bytes, sha256: hash.digest("hex") }
}

export function discard(): Writable {
  return new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
}

export function collect(): { sink: Writable; text: () => string } {
  const chunks: Buffer[] = []
  return {
    sink: new Writable({
      write(chunk: Buffer, _encoding, done) {
        chunks.push(chunk)
        done()
      },
    }),
    text: () => Buffer.concat(chunks).toString("utf8"),
  }
}
