import { pathToFileURL } from "node:url"
import {
  createDatabase,
  type Database,
  type Transaction,
} from "@clinic-os/db/db"
import { passwordSchema } from "@clinic-os/shared/administration"
import { hashPassword, verifyPassword } from "better-auth/crypto"
import {
  countActiveOwnerships,
  deleteSessionsForUser,
  lockCredentialAccount,
  setCredentialPassword,
} from "./repo.ts"

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Abort when the approved library composition is not what this command expects.
function assertLibraryComposition(): void {
  if (
    typeof hashPassword !== "function" ||
    typeof verifyPassword !== "function"
  ) {
    throw new Error("Password library composition mismatch")
  }
}

// Replaces the password of one owner and revokes that owner's sessions.
// Uses clinic_app with app.user_id for membership_discovery RLS, then clinic_auth for credentials and sessions.
export async function resetOwnerPassword(
  database: Database,
  input: { readonly userId: string; readonly password: string },
): Promise<void> {
  assertLibraryComposition()
  if (!UUID_PATTERN.test(input.userId))
    throw new Error("A user UUID is required")
  const parsed = passwordSchema.safeParse(input.password)
  if (!parsed.success) throw new Error("The password does not meet the policy")

  const hash = await hashPassword(input.password)
  await database.transaction(async (tx: Transaction) => {
    await tx.setRole("clinic_app")
    await tx.setLocal("app.clinic_id", "")
    await tx.setLocal("app.user_id", input.userId)
    if ((await countActiveOwnerships(tx.orm, input.userId)) === 0) {
      throw new Error("The user is not an active owner")
    }
    await tx.setRole("clinic_auth")
    const account = await lockCredentialAccount(tx.orm, input.userId)
    if (account === undefined)
      throw new Error("The user has no credential account")
    await setCredentialPassword(tx.orm, input.userId, hash)
    await deleteSessionsForUser(tx.orm, input.userId)
  })
}

// Reads the password from stdin without echo when stdin is a terminal. Never accepted as a flag.
async function readPassword(stdin: NodeJS.ReadStream): Promise<string> {
  if (!stdin.isTTY) {
    let data = ""
    for await (const chunk of stdin) data += String(chunk)
    return data.replace(/\r?\n$/u, "")
  }
  stdin.setRawMode(true)
  process.stderr.write("New password (input hidden): ")
  return new Promise((resolve) => {
    let value = ""
    const onData = (chunk: Buffer) => {
      const text = chunk.toString("utf8")
      if (text.includes("\r") || text.includes("\n")) {
        stdin.setRawMode(false)
        stdin.off("data", onData)
        process.stderr.write("\n")
        resolve(value)
        return
      }
      value += text
    }
    stdin.on("data", onData)
  })
}

// Local entry point. Requires --user-id and the operator database URL in the environment.
export async function runOperatorCommand(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const flagIndex = argv.indexOf("--user-id")
  const userId = flagIndex === -1 ? undefined : argv[flagIndex + 1]
  if (
    userId === undefined ||
    argv.some((arg) => arg.startsWith("--password"))
  ) {
    process.stderr.write(
      "Usage: operator --user-id <uuid> (password on stdin or terminal)\n",
    )
    return 2
  }
  const url = env.CLINIC_OPERATOR_DATABASE_URL?.trim()
  if (url === undefined || url === "") {
    process.stderr.write("CLINIC_OPERATOR_DATABASE_URL is required\n")
    return 2
  }
  const password = await readPassword(process.stdin)
  const database = createDatabase({ mode: "postgres", url })
  try {
    await resetOwnerPassword(database, { userId, password })
    process.stdout.write("Owner password replaced and sessions revoked.\n")
    return 0
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Operator command failed"
    process.stderr.write(`${message}\n`)
    return 1
  } finally {
    await database.close()
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runOperatorCommand(process.argv.slice(2), process.env).then((code) => {
    process.exitCode = code
  })
}
