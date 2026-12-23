import { z } from "zod"
import {
  dateSchema,
  idSchema,
  instantSchema,
  mobileSchema,
  pageQuerySchema,
} from "./base.ts"
import { roleSchema } from "./permissions.ts"

const HOUR_MINUTE_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/
const BASE64URL_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const END_OF_DAY = 24 * 60

function minutesOf(value: string): number {
  const match = HOUR_MINUTE_PATTERN.exec(value)
  if (match === null) {
    return Number.NaN
  }
  return Number(match[1]) * 60 + Number(match[2])
}

const startTimeSchema = z
  .string()
  .regex(HOUR_MINUTE_PATTERN)
  .refine((value) => minutesOf(value) < END_OF_DAY)

const endTimeSchema = z.string().refine((value) => {
  if (value === "24:00") {
    return true
  }
  return HOUR_MINUTE_PATTERN.test(value)
})

function endMinutesOf(value: string): number {
  return value === "24:00" ? END_OF_DAY : minutesOf(value)
}

function trimmedText(min: number, max: number) {
  return z.string().trim().min(min).max(max)
}

const nullableTrimmedText = (min: number, max: number) =>
  trimmedText(min, max).nullable()

const scheduleFieldsSchema = z.strictObject({
  providerId: idSchema,
  branchId: idSchema,
  weekday: z.int().min(1).max(7),
  startTime: startTimeSchema,
  endTime: endTimeSchema,
  slotMin: z
    .int()
    .min(5)
    .max(240)
    .refine((value) => value % 5 === 0),
})

export const scheduleSchema = scheduleFieldsSchema.refine(
  (value) => minutesOf(value.startTime) < endMinutesOf(value.endTime),
  { message: "startTime must be before endTime", path: ["endTime"] },
)

export type Schedule = z.infer<typeof scheduleSchema>

export const scheduleDtoSchema = scheduleFieldsSchema.extend({
  id: idSchema,
})

export type ScheduleDto = z.infer<typeof scheduleDtoSchema>

const exceptionDateSchema = dateSchema.refine((value) => {
  const year = Number(value.slice(0, 4))
  return year >= 2000 && year <= 2099
})

const offExceptionSchema = z.strictObject({
  providerId: idSchema,
  branchId: idSchema,
  date: exceptionDateSchema,
  kind: z.literal("off"),
  reason: nullableTrimmedText(1, 200).optional(),
})

const extraExceptionSchema = z
  .strictObject({
    providerId: idSchema,
    branchId: idSchema,
    date: exceptionDateSchema,
    kind: z.literal("extra"),
    startTime: startTimeSchema,
    endTime: endTimeSchema,
    reason: nullableTrimmedText(1, 200).optional(),
  })
  .refine((value) => minutesOf(value.startTime) < endMinutesOf(value.endTime), {
    message: "startTime must be before endTime",
    path: ["endTime"],
  })

export const scheduleExceptionSchema = z.discriminatedUnion("kind", [
  offExceptionSchema,
  extraExceptionSchema,
])

export type ScheduleException = z.infer<typeof scheduleExceptionSchema>

export const scheduleExceptionDtoSchema = z.strictObject({
  id: idSchema,
  providerId: idSchema,
  branchId: idSchema,
  date: exceptionDateSchema,
  kind: z.enum(["off", "extra"]),
  startTime: z.string().nullable(),
  endTime: z.string().nullable(),
  reason: z.string().nullable(),
})

export type ScheduleExceptionDto = z.infer<typeof scheduleExceptionDtoSchema>

export const appointmentOptionsSchema = z.strictObject({
  providers: z.array(z.strictObject({ id: idSchema, displayName: z.string() })),
  branches: z.array(z.strictObject({ id: idSchema, name: z.string() })),
})

export type AppointmentOptions = z.infer<typeof appointmentOptionsSchema>

export const scheduleListQuerySchema = pageQuerySchema.extend({
  providerId: idSchema.optional(),
  branchId: idSchema.optional(),
})

export const scheduleExceptionListQuerySchema = scheduleListQuerySchema.extend({
  date: exceptionDateSchema.optional(),
})

export const clinicPatchSchema = z.strictObject({
  name: trimmedText(1, 120),
})

export type ClinicPatch = z.infer<typeof clinicPatchSchema>

const branchFieldsSchema = z.strictObject({
  name: trimmedText(1, 120),
  address: trimmedText(1, 300).optional(),
  phone: mobileSchema.optional(),
})

export const branchCreateSchema = branchFieldsSchema

export const branchPatchSchema = z
  .strictObject({
    name: trimmedText(1, 120).optional(),
    address: trimmedText(1, 300).nullable().optional(),
    phone: mobileSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "patch must include at least one field",
  })

export const roomKindSchema = z.enum(["consultation", "procedure", "other"])

export const roomCreateSchema = z.strictObject({
  branchId: idSchema,
  name: trimmedText(1, 120),
  kind: roomKindSchema,
})

export const roomPatchSchema = z
  .strictObject({
    name: trimmedText(1, 120).optional(),
    kind: roomKindSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "patch must include at least one field",
  })

export const providerPatchSchema = z
  .strictObject({
    displayName: trimmedText(1, 120).optional(),
    specialtyCode: trimmedText(1, 64).nullable().optional(),
    licenseNo: trimmedText(1, 64).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "patch must include at least one field",
  })

export const clinicProfileSchema = z.strictObject({
  clinic: z.strictObject({ id: idSchema, name: z.string() }),
  branches: z.array(
    z.strictObject({
      id: idSchema,
      name: z.string(),
      address: z.string().nullable(),
      phone: mobileSchema.nullable(),
    }),
  ),
  providers: z.array(
    z.strictObject({
      id: idSchema,
      displayName: z.string(),
      specialtyCode: z.string().nullable(),
      licenseNo: z.string().nullable(),
    }),
  ),
})

export type ClinicProfile = z.infer<typeof clinicProfileSchema>

export const nonOwnerRoleSchema = z.enum([
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
])

export type NonOwnerRole = z.infer<typeof nonOwnerRoleSchema>

const roleActionSchema = z
  .strictObject({
    action: z.literal("role"),
    role: nonOwnerRoleSchema,
    providerName: trimmedText(1, 120).optional(),
  })
  .superRefine((value, context) => {
    if (value.role === "doctor" && value.providerName === undefined) {
      context.addIssue({
        code: "custom",
        message: "providerName is required for role doctor",
        path: ["providerName"],
      })
    }
    if (value.role !== "doctor" && value.providerName !== undefined) {
      context.addIssue({
        code: "custom",
        message: "providerName is only allowed for role doctor",
        path: ["providerName"],
      })
    }
  })

export const staffPatchSchema = z.discriminatedUnion("action", [
  roleActionSchema,
  z.strictObject({ action: z.literal("deactivate") }),
  z.strictObject({ action: z.literal("reactivate") }),
])

export type StaffPatch = z.infer<typeof staffPatchSchema>

export const adminStaffDtoSchema = z.strictObject({
  membershipId: idSchema,
  userId: idSchema,
  name: z.string(),
  role: roleSchema,
  active: z.boolean(),
})

export type AdminStaffDto = z.infer<typeof adminStaffDtoSchema>

export const staffDirectoryEntrySchema = z.strictObject({
  userId: idSchema,
  name: z.string(),
  active: z.boolean(),
})

export const pendingInvitationSchema = z.strictObject({
  id: idSchema,
  email: z.email(),
  role: roleSchema,
  managed: z.boolean(),
  expiresAt: instantSchema,
})

export type PendingInvitation = z.infer<typeof pendingInvitationSchema>

export const managedInviteRequestSchema = z.strictObject({
  email: z.email(),
  role: nonOwnerRoleSchema,
})

export type ManagedInviteRequest = z.infer<typeof managedInviteRequestSchema>

function passwordLength(value: string): number {
  return Array.from(value).length
}

export const passwordSchema = z.string().refine((value) => {
  const length = passwordLength(value)
  return length >= 12 && length <= 128
})

const acceptInviteBaseSchema = z.strictObject({
  clinicId: idSchema,
  token: z.string().regex(BASE64URL_TOKEN_PATTERN),
  name: trimmedText(1, 120).optional(),
  password: passwordSchema.optional(),
})

export const acceptInviteRequestSchema = acceptInviteBaseSchema.refine(
  (value) => (value.name === undefined) === (value.password === undefined),
  { message: "name and password must be supplied together" },
)

export type AcceptInviteRequest = z.infer<typeof acceptInviteRequestSchema>

export const passwordResetIssueSchema = z.strictObject({
  membershipId: idSchema,
})

export const passwordResetIssuePayloadSchema = z.strictObject({
  membershipId: idSchema,
  password: passwordSchema,
})

export type PasswordResetIssue = z.infer<typeof passwordResetIssueSchema>
