import { describe, expect, it } from "vitest"
import {
  acceptInviteRequestSchema,
  branchCreateSchema,
  branchPatchSchema,
  clinicPatchSchema,
  managedInviteRequestSchema,
  passwordSchema,
  providerPatchSchema,
  roomCreateSchema,
  roomPatchSchema,
  scheduleExceptionSchema,
  scheduleSchema,
  staffPatchSchema,
} from "./administration.ts"

const providerId = "018f0000-0000-7000-8000-000000000001"
const branchId = "018f0000-0000-7000-8000-000000000002"

const baseSchedule = {
  providerId,
  branchId,
  weekday: 1,
  startTime: "09:00",
  endTime: "10:00",
  slotMin: 15,
}

describe("schedule contracts", () => {
  it("accepts a 09:00-10:00 grid of 15 minutes", () => {
    expect(scheduleSchema.safeParse(baseSchedule).success).toBe(true)
  })

  it("accepts an evening block that ends at 24:00", () => {
    expect(
      scheduleSchema.safeParse({
        ...baseSchedule,
        startTime: "18:00",
        endTime: "24:00",
      }).success,
    ).toBe(true)
  })

  it.each([
    ["equal 24:00 start and end", { startTime: "24:00", endTime: "24:00" }],
    ["start with seconds", { startTime: "09:00:01" }],
    ["a grid of 7 minutes", { slotMin: 7 }],
    ["equal start and end", { startTime: "09:00", endTime: "09:00" }],
  ])("rejects %s", (_name, override) => {
    expect(
      scheduleSchema.safeParse({ ...baseSchedule, ...override }).success,
    ).toBe(false)
  })
})

describe("schedule exception contracts", () => {
  const offBase = {
    providerId,
    branchId,
    date: "2026-01-07",
    kind: "off",
  }

  it("accepts a valid off exception on a date in range", () => {
    expect(scheduleExceptionSchema.safeParse(offBase).success).toBe(true)
  })

  it("rejects an off exception that carries a start time", () => {
    expect(
      scheduleExceptionSchema.safeParse({ ...offBase, startTime: "09:00" })
        .success,
    ).toBe(false)
  })

  it("rejects a date outside 2000-2099", () => {
    expect(
      scheduleExceptionSchema.safeParse({ ...offBase, date: "2100-01-01" })
        .success,
    ).toBe(false)
  })

  it("rejects an extra exception without an end time", () => {
    expect(
      scheduleExceptionSchema.safeParse({
        ...offBase,
        kind: "extra",
        startTime: "09:00",
      }).success,
    ).toBe(false)
  })
})

describe("clinic, branch, and room contracts", () => {
  it("trims and bounds the clinic name", () => {
    expect(clinicPatchSchema.parse({ name: "  Clinic  " }).name).toBe("Clinic")
    expect(clinicPatchSchema.safeParse({ name: "   " }).success).toBe(false)
  })

  it("parses a named branch with a canonical phone", () => {
    expect(
      branchCreateSchema.safeParse({
        name: "Main",
        address: "Street 1",
        phone: "+201012345678",
      }).success,
    ).toBe(true)
  })

  it("rejects a local phone number", () => {
    expect(
      branchCreateSchema.safeParse({ name: "Main", phone: "01012345678" })
        .success,
    ).toBe(false)
  })

  it.each(["consultation", "procedure", "other"])(
    "parses a room of kind %s",
    (kind) => {
      expect(
        roomCreateSchema.safeParse({ branchId, name: "Room 1", kind }).success,
      ).toBe(true)
    },
  )

  it("rejects a room patch that tries to move the room", () => {
    expect(
      roomPatchSchema.safeParse({ name: "Room 2", branchId }).success,
    ).toBe(false)
  })

  it("rejects an empty room patch", () => {
    expect(roomPatchSchema.safeParse({}).success).toBe(false)
  })

  it("rejects an empty provider patch and accepts nulls for optional codes", () => {
    expect(providerPatchSchema.safeParse({}).success).toBe(false)
    expect(
      providerPatchSchema.safeParse({ specialtyCode: null, licenseNo: null })
        .success,
    ).toBe(true)
  })
})

describe("staff contracts", () => {
  it("rejects the owner role as a staff role change", () => {
    expect(
      staffPatchSchema.safeParse({ action: "role", role: "owner" }).success,
    ).toBe(false)
  })

  it("requires providerName for role doctor", () => {
    expect(
      staffPatchSchema.safeParse({ action: "role", role: "doctor" }).success,
    ).toBe(false)
    expect(
      staffPatchSchema.safeParse({
        action: "role",
        role: "doctor",
        providerName: "Dr Synthetic",
      }).success,
    ).toBe(true)
  })

  it("forbids providerName for a non-doctor role", () => {
    expect(
      staffPatchSchema.safeParse({
        action: "role",
        role: "nurse",
        providerName: "Nurse Synthetic",
      }).success,
    ).toBe(false)
  })

  it("rejects an unknown action", () => {
    expect(staffPatchSchema.safeParse({ action: "delete" }).success).toBe(false)
  })

  it("accepts reactivate", () => {
    expect(staffPatchSchema.safeParse({ action: "reactivate" }).success).toBe(
      true,
    )
  })

  it("rejects a managed invite that supplies a clinic identifier", () => {
    expect(
      managedInviteRequestSchema.safeParse({
        email: "staff@example.test",
        role: "nurse",
        clinicId: providerId,
      }).success,
    ).toBe(false)
  })
})

describe("password and invitation contracts", () => {
  it("rejects a password of 11 characters and accepts 12", () => {
    expect(passwordSchema.safeParse("a".repeat(11)).success).toBe(false)
    expect(passwordSchema.safeParse("a".repeat(12)).success).toBe(true)
  })

  it("rejects a password of 129 characters and accepts 128", () => {
    expect(passwordSchema.safeParse("a".repeat(129)).success).toBe(false)
    expect(passwordSchema.safeParse("a".repeat(128)).success).toBe(true)
  })

  it("preserves leading spaces in a password", () => {
    expect(passwordSchema.parse("  synthetic-pass")).toBe("  synthetic-pass")
  })

  it("requires name and password together in an accept-invite request", () => {
    const base = {
      clinicId: providerId,
      token: "A".repeat(43),
    }
    expect(acceptInviteRequestSchema.safeParse(base).success).toBe(true)
    expect(
      acceptInviteRequestSchema.safeParse({ ...base, name: "Synthetic" })
        .success,
    ).toBe(false)
    expect(
      acceptInviteRequestSchema.safeParse({
        ...base,
        name: "Synthetic",
        password: "synthetic-password-1",
      }).success,
    ).toBe(true)
  })

  it("allows clearing branch address and phone with null while keeping omitted fields undefined", () => {
    expect(branchPatchSchema.parse({ address: null, phone: null })).toEqual({
      address: null,
      phone: null,
    })
    expect(branchPatchSchema.parse({ name: "فرع جديد" })).toEqual({
      name: "فرع جديد",
    })
    expect(branchPatchSchema.safeParse({ address: "" }).success).toBe(false)
  })
})
