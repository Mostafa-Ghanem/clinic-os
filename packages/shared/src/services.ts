import { z } from "zod"
import { idSchema, instantSchema, moneySchema } from "./base.ts"

const serviceNameArSchema = z.string().trim().min(1).max(120)
const serviceNameEnSchema = z.string().trim().min(1).max(120).nullable()
const serviceDurationSchema = z
  .int()
  .min(5)
  .max(240)
  .refine((durationMin) => durationMin % 5 === 0)
const serviceProviderIdsSchema = z
  .array(idSchema)
  .max(50)
  .refine((providerIds) => new Set(providerIds).size === providerIds.length)

export const serviceKindSchema = z.enum([
  "consultation",
  "follow_up",
  "procedure",
])

export const serviceCreateSchema = z.strictObject({
  nameAr: serviceNameArSchema,
  nameEn: serviceNameEnSchema.default(null),
  kind: serviceKindSchema,
  durationMin: serviceDurationSchema,
  pricePiastres: moneySchema,
  onlineVisible: z.boolean().default(false),
  providerIds: serviceProviderIdsSchema.default([]),
})

export const servicePatchSchema = z
  .strictObject({
    nameAr: serviceNameArSchema.optional(),
    nameEn: serviceNameEnSchema.optional(),
    kind: serviceKindSchema.optional(),
    durationMin: serviceDurationSchema.optional(),
    pricePiastres: moneySchema.optional(),
    onlineVisible: z.boolean().optional(),
    providerIds: serviceProviderIdsSchema.optional(),
  })
  .refine(
    (patch) => Object.values(patch).some((value) => value !== undefined),
    {
      message: "At least one service field is required",
    },
  )

export const serviceSchema = z.strictObject({
  id: idSchema,
  nameAr: serviceNameArSchema,
  nameEn: serviceNameEnSchema,
  kind: serviceKindSchema,
  durationMin: serviceDurationSchema,
  pricePiastres: moneySchema,
  onlineVisible: z.boolean(),
  providerIds: serviceProviderIdsSchema,
  createdAt: instantSchema,
  updatedAt: instantSchema,
})

export const serviceListSchema = z.strictObject({
  data: z.array(serviceSchema),
  page: z.int().min(1).max(1_000_000),
  pageSize: z.int().min(1).max(100),
  total: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
})

export type ServiceKind = z.infer<typeof serviceKindSchema>
export type ServiceCreate = z.infer<typeof serviceCreateSchema>
export type ServicePatch = z.infer<typeof servicePatchSchema>
export type Service = z.infer<typeof serviceSchema>
export type ServiceList = z.infer<typeof serviceListSchema>
