import { z } from "zod"
import { dateSchema, idSchema } from "./base.ts"

export const NUMBERS_MAX_RANGE_DAYS = 366

// Both dates are Africa/Cairo calendar days and are inclusive.
export const clinicNumbersQuerySchema = z
  .strictObject({
    from: dateSchema,
    to: dateSchema,
    branchId: idSchema.optional(),
  })
  .refine(
    (value) => {
      const days =
        (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000 + 1
      return days >= 1 && days <= NUMBERS_MAX_RANGE_DAYS
    },
    { path: ["to"], message: "Invalid date range" },
  )

const piastres = z.int().min(0)
const tally = z.int().min(0)

export const clinicNumbersSchema = z.strictObject({
  from: dateSchema,
  to: dateSchema,
  branchId: idSchema.nullable(),
  revenue: z.strictObject({
    collectedPiastres: piastres,
    refundedPiastres: piastres,
    // Negative when refunds in the range exceed collections.
    netPiastres: z.int(),
  }),
  attendance: z.strictObject({
    attended: tally,
    noShow: tally,
    cancelled: tally,
    // Past appointments nobody marked either way.
    unresolved: tally,
    // attended / (attended + noShow) in hundredths of a percent.
    rateBasisPoints: z.int().min(0).max(10_000).nullable(),
  }),
  newPatients: tally,
  busyHours: z.array(
    z.strictObject({
      // ISO weekday: 1 is Monday, 7 is Sunday.
      weekday: z.int().min(1).max(7),
      hour: z.int().min(0).max(23),
      appointments: z.int().min(1),
    }),
  ),
})

export type ClinicNumbersQuery = z.infer<typeof clinicNumbersQuerySchema>
export type ClinicNumbers = z.infer<typeof clinicNumbersSchema>
