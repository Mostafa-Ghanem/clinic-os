import type { Database, Transaction } from "@clinic-os/db/db"
import { branches, clinics } from "@clinic-os/db/schema/locations"
import { memberships, providers } from "@clinic-os/db/schema/staff"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"
import {
  type AuthConfig,
  type CreateIdentityInput,
  createIdentity,
} from "./instance.ts"

export type OwnerRegistrationInput = CreateIdentityInput & {
  readonly clinicName: string
  readonly clinicSlug: string
}
export type OwnerRegistrationResult = Readonly<{
  clinicId: string
  userId: string
}>

function hasUniqueConstraint(error: unknown, constraint: string): boolean {
  if (typeof error !== "object" || error === null) return false
  const record = error as {
    constraint?: unknown
    message?: unknown
    cause?: unknown
  }
  if (record.constraint === constraint) return true
  if (
    typeof record.message === "string" &&
    record.message.includes(constraint)
  ) {
    return true
  }
  return hasUniqueConstraint(record.cause, constraint)
}

export async function registerOwner(
  database: Database,
  config: AuthConfig,
  input: OwnerRegistrationInput,
  claim?: (tx: Transaction) => Promise<boolean>,
): Promise<OwnerRegistrationResult> {
  const clinicId = uuidv7()
  const branchId = uuidv7()
  const membershipId = uuidv7()
  const providerId = uuidv7()

  try {
    return await database.transaction(async (tx) => {
      await tx.setRole("clinic_auth")
      if (claim !== undefined && !(await claim(tx)))
        throw new AppError("FORBIDDEN")
      const identity = await createIdentity(tx, config, {
        name: input.name,
        email: input.email,
        password: input.password,
      })

      await tx.setRole("clinic_app")
      await tx.setLocal("app.clinic_id", clinicId)
      await tx.orm.insert(clinics).values({
        id: clinicId,
        name: input.clinicName,
        slug: input.clinicSlug,
      })
      await tx.orm.insert(branches).values({
        id: branchId,
        clinicId,
        name: "Default",
      })
      await tx.orm.insert(memberships).values({
        id: membershipId,
        clinicId,
        userId: identity.id,
        role: "owner",
      })
      await tx.orm.insert(providers).values({
        id: providerId,
        clinicId,
        userId: identity.id,
        displayName: input.name,
      })

      return { clinicId, userId: identity.id }
    })
  } catch (error) {
    if (
      hasUniqueConstraint(error, "clinics_slug_key") ||
      hasUniqueConstraint(error, "users_email_key")
    ) {
      throw new AppError("CONFLICT")
    }
    throw error
  }
}
