import type { Id } from "@clinic-os/shared/base"
import type { BookingSettingsUpdate } from "@clinic-os/shared/booking-settings"
import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import { readSettings, replaceSettings } from "./settings-repo.ts"

export function createSettingsService(deps: {
  clock: () => Date
  newId: () => Id
}) {
  return {
    async get(scope: TenantContext) {
      const value = await readSettings(scope)
      if (!value) throw new AppError("NOT_FOUND")
      return value
    },
    async put(scope: TenantContext, input: BookingSettingsUpdate) {
      try {
        const value = await replaceSettings(
          scope,
          input,
          deps.clock().toISOString(),
          deps.newId,
        )
        if (!value) throw new AppError("NOT_FOUND")
        return value
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === "deposit_capability_disabled"
        )
          throw new AppError("VALIDATION_ERROR", [
            { path: "body.depositPiastres", code: "capability_disabled" },
          ])
        throw error
      }
    },
  }
}
