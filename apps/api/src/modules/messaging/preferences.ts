import { type Id, instantSchema, mobileSchema } from "@clinic-os/shared/base"
import { v7 as uuidv7 } from "uuid"
import type {
  PreferenceScope,
  PreferencesRepository,
} from "./preferences-repo.ts"
import { preferencesRepository } from "./preferences-repo.ts"

export interface BookingConsentInput {
  readonly phoneE164: string
  readonly reminderOptIn: boolean
  readonly verifiedAt: string | null
}

export interface OptOutInput {
  readonly phoneE164: string
  readonly at: string
}

export interface PreferencesServiceDependencies {
  readonly repository?: PreferencesRepository
  readonly newId?: () => Id
}

export async function recordBookingConsent(
  scope: PreferenceScope,
  input: BookingConsentInput,
  dependencies: PreferencesServiceDependencies = {},
): Promise<boolean> {
  if (!input.reminderOptIn || input.verifiedAt === null) return false
  const repository = dependencies.repository ?? preferencesRepository
  return repository.grantOptIn(scope, {
    id: (dependencies.newId ?? uuidv7)(),
    phoneE164: mobileSchema.parse(input.phoneE164),
    verifiedAt: instantSchema.parse(input.verifiedAt),
  })
}

export async function optOut(
  scope: PreferenceScope,
  input: OptOutInput,
  dependencies: PreferencesServiceDependencies = {},
): Promise<void> {
  const repository = dependencies.repository ?? preferencesRepository
  await repository.optOut(
    scope,
    (dependencies.newId ?? uuidv7)(),
    mobileSchema.parse(input.phoneE164),
    instantSchema.parse(input.at),
  )
}
