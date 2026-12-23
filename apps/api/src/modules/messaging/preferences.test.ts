import type { Id, Mobile } from "@clinic-os/shared/base"
import { describe, expect, it } from "vitest"
import { optOut, recordBookingConsent } from "./preferences.ts"
import type {
  PreferenceScope,
  PreferencesRepository,
  ReminderPreference,
} from "./preferences-repo.ts"

const clinicA = "00000000-0000-7000-8000-000000000001" as Id
const clinicB = "00000000-0000-7000-8000-000000000002" as Id
const phone = "+201000000000" as Mobile
const at = "2026-01-06T07:00:00.000Z"

function scope(clinicId: Id): PreferenceScope {
  return { clinicId, orm: {} as PreferenceScope["orm"] }
}

class MemoryPreferences implements PreferencesRepository {
  readonly rows = new Map<string, ReminderPreference>()
  readonly updatedAt = new Map<string, string>()
  readonly deletedCalls: { clinicId: Id; phone: Mobile }[] = []

  private key(clinicId: Id, phoneE164: Mobile): string {
    return `${clinicId}:${phoneE164}`
  }

  async read(target: PreferenceScope, phoneE164: Mobile) {
    return (
      this.rows.get(this.key(target.clinicId, phoneE164)) ?? {
        optedIn: false,
        stoppedAt: null,
      }
    )
  }

  async grantOptIn(
    target: PreferenceScope,
    input: { readonly phoneE164: Mobile; readonly verifiedAt: string },
  ) {
    const key = this.key(target.clinicId, input.phoneE164)
    const previous = this.rows.get(key)
    if (
      (this.updatedAt.get(key) ?? "") > input.verifiedAt ||
      (previous?.stoppedAt !== null &&
        previous?.stoppedAt !== undefined &&
        previous.stoppedAt >= input.verifiedAt)
    ) {
      return false
    }
    this.rows.set(key, { optedIn: true, stoppedAt: null })
    this.updatedAt.set(key, input.verifiedAt)
    return true
  }

  async optOut(
    target: PreferenceScope,
    _id: Id,
    phoneE164: Mobile,
    stoppedAt: string,
  ) {
    const key = this.key(target.clinicId, phoneE164)
    if ((this.updatedAt.get(key) ?? "") > stoppedAt) return
    this.rows.set(key, {
      optedIn: false,
      stoppedAt,
    })
    this.updatedAt.set(key, stoppedAt)
    this.deletedCalls.push({ clinicId: target.clinicId, phone: phoneE164 })
  }
}

describe("phone reminder consent", () => {
  it("requires explicit opt-in and a verified booking", async () => {
    const repository = new MemoryPreferences()
    const dependencies = { repository, newId: () => clinicA }
    expect(
      await recordBookingConsent(
        scope(clinicA),
        {
          phoneE164: phone,
          reminderOptIn: false,
          verifiedAt: at,
        },
        dependencies,
      ),
    ).toBe(false)
    expect(
      await recordBookingConsent(
        scope(clinicA),
        {
          phoneE164: phone,
          reminderOptIn: true,
          verifiedAt: null,
        },
        dependencies,
      ),
    ).toBe(false)
    expect(repository.rows.size).toBe(0)
    expect(
      await recordBookingConsent(
        scope(clinicA),
        {
          phoneE164: phone,
          reminderOptIn: true,
          verifiedAt: at,
        },
        dependencies,
      ),
    ).toBe(true)
  })

  it("keeps STOP durable across retries and requires newer verification to opt in again", async () => {
    const repository = new MemoryPreferences()
    const target = scope(clinicA)
    const dependencies = { repository, newId: () => clinicA }
    await optOut(target, { phoneE164: phone, at }, dependencies)
    await optOut(target, { phoneE164: phone, at }, dependencies)
    expect(repository.deletedCalls).toHaveLength(2)
    expect(
      await recordBookingConsent(
        target,
        {
          phoneE164: phone,
          reminderOptIn: true,
          verifiedAt: at,
        },
        dependencies,
      ),
    ).toBe(false)
    expect(
      await recordBookingConsent(
        target,
        {
          phoneE164: phone,
          reminderOptIn: true,
          verifiedAt: "2026-01-06T07:00:01.000Z",
        },
        dependencies,
      ),
    ).toBe(true)
    expect(await repository.read(target, phone)).toEqual({
      optedIn: true,
      stoppedAt: null,
    })
    await recordBookingConsent(
      target,
      { phoneE164: phone, reminderOptIn: true, verifiedAt: at },
      dependencies,
    )
    await optOut(target, { phoneE164: phone, at }, dependencies)
    expect(await repository.read(target, phone)).toEqual({
      optedIn: true,
      stoppedAt: null,
    })
  })

  it("keeps the same phone isolated by clinic", async () => {
    const repository = new MemoryPreferences()
    const dependencies = { repository, newId: () => clinicA }
    await recordBookingConsent(
      scope(clinicA),
      { phoneE164: phone, reminderOptIn: true, verifiedAt: at },
      dependencies,
    )
    await optOut(scope(clinicB), { phoneE164: phone, at }, dependencies)
    expect(await repository.read(scope(clinicA), phone)).toEqual({
      optedIn: true,
      stoppedAt: null,
    })
    expect(await repository.read(scope(clinicB), phone)).toEqual({
      optedIn: false,
      stoppedAt: at,
    })
  })
})
