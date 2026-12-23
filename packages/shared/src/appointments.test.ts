import { describe, expect, it } from "vitest"
import {
  appointmentBookingOptionsSchema,
  appointmentCalendarQuerySchema,
  appointmentCreateSchema,
  appointmentListSchema,
  appointmentPatchSchema,
  appointmentSchema,
  appointmentSlotsQuerySchema,
  appointmentSlotsSchema,
  appointmentSourceSchema,
  appointmentStatusSchema,
  canReschedule,
  isBlocking,
  transitionDecision,
} from "./appointments.ts"

const STATUSES = [
  "booked",
  "confirmed",
  "arrived",
  "in_room",
  "done",
  "no_show",
  "cancelled",
] as const

const EXPLICIT_CHANGES: readonly (readonly [string, string])[] = [
  ["booked", "confirmed"],
  ["booked", "arrived"],
  ["booked", "no_show"],
  ["booked", "cancelled"],
  ["confirmed", "arrived"],
  ["confirmed", "no_show"],
  ["confirmed", "cancelled"],
  ["arrived", "in_room"],
  ["arrived", "cancelled"],
  ["in_room", "done"],
]

const patientId = "018f0f0f-0000-7000-8000-000000000001"
const providerId = "018f0f0f-0000-7000-8000-000000000002"
const branchId = "018f0f0f-0000-7000-8000-000000000003"
const serviceId = "018f0f0f-0000-7000-8000-000000000004"
const roomId = "018f0f0f-0000-7000-8000-000000000005"
const appointmentId = "018f0f0f-0000-7000-8000-000000000006"
const uuidV4Room = "c8081953-2181-4436-8fc6-3c3c50ad50ab"

const validCreate = {
  patientId,
  providerId,
  branchId,
  serviceId,
  startsAt: "2026-01-07T07:00:00.000Z",
  source: "phone",
}

const validAppointment = {
  id: appointmentId,
  patientId,
  patientName: "مريض تجريبي",
  providerId,
  branchId,
  serviceId,
  roomId: null,
  startsAt: "2026-01-07T07:00:00.000Z",
  endsAt: "2026-01-07T07:30:00.000Z",
  status: "booked",
  source: "phone",
  bookingCode: "ABCD0123EF45",
  notes: null,
  createdAt: "2026-01-06T10:00:00.000Z",
  updatedAt: "2026-01-06T10:00:00.000Z",
}

describe("appointment status transitions", () => {
  it("matches the explicit adjacency for all 49 status pairs", () => {
    expect(STATUSES.length * STATUSES.length).toBe(49)
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const expected =
          from === to
            ? "noop"
            : EXPLICIT_CHANGES.some(
                  ([edgeFrom, edgeTo]) => edgeFrom === from && edgeTo === to,
                )
              ? "change"
              : "invalid"
        expect(transitionDecision(from, to), `${from} -> ${to}`).toBe(expected)
      }
    }
  })

  it.each(STATUSES)("treats %s -> %s as a noop", (status) => {
    expect(transitionDecision(status, status)).toBe("noop")
  })

  it("keeps done, no_show and cancelled terminal", () => {
    for (const terminal of ["done", "no_show", "cancelled"] as const) {
      for (const to of STATUSES) {
        if (to !== terminal) {
          expect(transitionDecision(terminal, to)).toBe("invalid")
        }
      }
    }
  })

  it("marks booked, confirmed, arrived and in_room as blocking", () => {
    expect(STATUSES.filter((status) => isBlocking(status))).toEqual([
      "booked",
      "confirmed",
      "arrived",
      "in_room",
    ])
    expect(isBlocking("done")).toBe(false)
    expect(isBlocking("no_show")).toBe(false)
    expect(isBlocking("cancelled")).toBe(false)
  })

  it("allows rescheduling only for booked and confirmed", () => {
    expect(STATUSES.filter((status) => canReschedule(status))).toEqual([
      "booked",
      "confirmed",
    ])
  })
})

describe("appointment status and source schemas", () => {
  it("accepts every status and rejects unknown statuses", () => {
    for (const status of STATUSES) {
      expect(appointmentStatusSchema.parse(status)).toBe(status)
    }
    expect(appointmentStatusSchema.safeParse("pending").success).toBe(false)
  })

  it("accepts online as a read source", () => {
    expect(appointmentSourceSchema.parse("online")).toBe("online")
    expect(appointmentSourceSchema.parse("walk_in")).toBe("walk_in")
    expect(appointmentSourceSchema.safeParse("fax").success).toBe(false)
  })
})

describe("appointment create", () => {
  it("applies null defaults for roomId and notes", () => {
    expect(appointmentCreateSchema.parse(validCreate)).toEqual({
      ...validCreate,
      roomId: null,
      notes: null,
    })
  })

  it("trims notes and keeps a supplied room", () => {
    expect(
      appointmentCreateSchema.parse({
        ...validCreate,
        roomId,
        notes: "  ملاحظة  ",
      }),
    ).toMatchObject({ roomId, notes: "ملاحظة" })
  })

  it("rejects online source, client-supplied endsAt and status", () => {
    expect(
      appointmentCreateSchema.safeParse({ ...validCreate, source: "online" })
        .success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({
        ...validCreate,
        endsAt: "2026-01-07T07:30:00.000Z",
      }).success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({ ...validCreate, status: "booked" })
        .success,
    ).toBe(false)
  })

  it("rejects a UUIDv4 room, a +02:00 offset and nonzero seconds", () => {
    expect(
      appointmentCreateSchema.safeParse({ ...validCreate, roomId: uuidV4Room })
        .success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({
        ...validCreate,
        startsAt: "2026-01-07T09:00:00.000+02:00",
      }).success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({
        ...validCreate,
        startsAt: "2026-01-07T07:00:30.000Z",
      }).success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({
        ...validCreate,
        startsAt: "2026-01-07T07:00:00.500Z",
      }).success,
    ).toBe(false)
  })

  it("rejects blank notes and notes over 500 characters", () => {
    expect(
      appointmentCreateSchema.safeParse({ ...validCreate, notes: "   " })
        .success,
    ).toBe(false)
    expect(
      appointmentCreateSchema.safeParse({
        ...validCreate,
        notes: "x".repeat(501),
      }).success,
    ).toBe(false)
  })
})

describe("appointment patch", () => {
  it("accepts transition, reschedule and notes actions", () => {
    expect(
      appointmentPatchSchema.parse({ action: "transition", status: "done" }),
    ).toEqual({ action: "transition", status: "done" })
    expect(
      appointmentPatchSchema.parse({
        action: "reschedule",
        startsAt: "2026-01-07T08:00:00.000Z",
      }),
    ).toEqual({ action: "reschedule", startsAt: "2026-01-07T08:00:00.000Z" })
  })

  it("accepts notes null and rejects blank notes", () => {
    expect(
      appointmentPatchSchema.parse({ action: "notes", notes: null }),
    ).toEqual({ action: "notes", notes: null })
    expect(
      appointmentPatchSchema.safeParse({ action: "notes", notes: "  " })
        .success,
    ).toBe(false)
  })

  it("rejects unknown actions and fields outside the chosen action", () => {
    expect(appointmentPatchSchema.safeParse({ action: "delete" }).success).toBe(
      false,
    )
    expect(
      appointmentPatchSchema.safeParse({
        action: "transition",
        status: "done",
        startsAt: "2026-01-07T08:00:00.000Z",
      }).success,
    ).toBe(false)
    expect(
      appointmentPatchSchema.safeParse({
        action: "reschedule",
        startsAt: "2026-01-07T08:00:00.000Z",
        source: "phone",
      }).success,
    ).toBe(false)
  })
})

describe("appointment read contracts", () => {
  it("accepts a complete appointment and a room when present", () => {
    expect(appointmentSchema.parse(validAppointment)).toEqual(validAppointment)
    expect(
      appointmentSchema.parse({
        ...validAppointment,
        roomId,
        source: "online",
      }),
    ).toMatchObject({ roomId, source: "online" })
  })

  it("requires patientName and rejects a missing field", () => {
    const { patientName: _unused, ...withoutName } = validAppointment
    expect(appointmentSchema.safeParse(withoutName).success).toBe(false)
    expect(
      appointmentSchema.safeParse({ ...validAppointment, patientName: " " })
        .success,
    ).toBe(false)
  })

  it("accepts booking codes of 12 uppercase ASCII alphanumerics only", () => {
    expect(
      appointmentSchema.safeParse({
        ...validAppointment,
        bookingCode: "ABCD0123EF45",
      }).success,
    ).toBe(true)
    expect(
      appointmentSchema.safeParse({
        ...validAppointment,
        bookingCode: "abcd0123ef45",
      }).success,
    ).toBe(false)
    expect(
      appointmentSchema.safeParse({
        ...validAppointment,
        bookingCode: "ABCD0123EF4",
      }).success,
    ).toBe(false)
  })

  it("wraps appointments in the base pagination list shape", () => {
    expect(
      appointmentListSchema.parse({
        data: [validAppointment],
        page: 1,
        pageSize: 20,
        total: 1,
      }).data,
    ).toHaveLength(1)
    expect(
      appointmentListSchema.safeParse({
        data: [],
        page: 0,
        pageSize: 20,
        total: 0,
      }).success,
    ).toBe(false)
  })
})

describe("appointment queries and responses", () => {
  it("parses calendar query defaults for Jan 7 page 1 size 20", () => {
    expect(
      appointmentCalendarQuerySchema.parse({ date: "2026-01-07" }),
    ).toEqual({ date: "2026-01-07", page: 1, pageSize: 20 })
    expect(
      appointmentCalendarQuerySchema.parse({
        date: "2026-01-07",
        page: "1",
        pageSize: "20",
        branchId,
        providerId,
      }),
    ).toEqual({
      date: "2026-01-07",
      page: 1,
      pageSize: 20,
      branchId,
      providerId,
    })
  })

  it("rejects dates outside the planning range and impossible dates", () => {
    expect(
      appointmentCalendarQuerySchema.safeParse({ date: "2100-01-01" }).success,
    ).toBe(false)
    expect(
      appointmentCalendarQuerySchema.safeParse({ date: "1999-12-31" }).success,
    ).toBe(false)
    expect(
      appointmentCalendarQuerySchema.safeParse({ date: "2026-02-29" }).success,
    ).toBe(false)
    expect(
      appointmentCalendarQuerySchema.safeParse({ date: "2000-01-01" }).success,
    ).toBe(true)
  })

  it("rejects array-valued query parameters as a schema-level proxy", () => {
    expect(
      appointmentCalendarQuerySchema.safeParse({
        date: "2026-01-07",
        page: ["1", "2"],
      }).success,
    ).toBe(false)
  })

  it("requires every slots query field except roomId", () => {
    const slotsQuery = {
      date: "2026-01-07",
      branchId,
      providerId,
      serviceId,
    }
    expect(appointmentSlotsQuerySchema.parse(slotsQuery)).toEqual(slotsQuery)
    expect(
      appointmentSlotsQuerySchema.parse({ ...slotsQuery, roomId }),
    ).toMatchObject({ roomId })
    expect(
      appointmentSlotsQuerySchema.safeParse({
        ...slotsQuery,
        serviceId: undefined,
      }).success,
    ).toBe(false)
  })

  it("accepts slot responses with instant bounds only", () => {
    expect(
      appointmentSlotsSchema.parse({
        data: [
          {
            startsAt: "2026-01-07T07:00:00.000Z",
            endsAt: "2026-01-07T07:30:00.000Z",
          },
        ],
      }).data,
    ).toHaveLength(1)
    expect(
      appointmentSlotsSchema.safeParse({
        data: [
          {
            startsAt: "2026-01-07T07:00:00.000Z",
            endsAt: "2026-01-07T07:30:00+02:00",
          },
        ],
      }).success,
    ).toBe(false)
  })

  it("requires isSelf on every booking option provider", () => {
    const options = {
      data: {
        branches: [{ id: branchId, name: "الفرع الرئيسي" }],
        providers: [{ id: providerId, name: "د. تجريبي", isSelf: true }],
        services: [],
        rooms: [],
      },
    }
    expect(appointmentBookingOptionsSchema.parse(options)).toEqual(options)
    expect(
      appointmentBookingOptionsSchema.parse({
        data: {
          ...options.data,
          providers: [{ id: providerId, name: "د. تجريبي", isSelf: false }],
        },
      }).data.providers,
    ).toEqual([{ id: providerId, name: "د. تجريبي", isSelf: false }])
    expect(
      appointmentBookingOptionsSchema.safeParse({
        data: {
          ...options.data,
          providers: [{ id: providerId, name: "د. تجريبي" }],
        },
      }).success,
    ).toBe(false)
    expect(
      appointmentBookingOptionsSchema.safeParse({
        data: {
          ...options.data,
          providers: [{ id: providerId, name: "د. تجريبي", isSelf: "yes" }],
        },
      }).success,
    ).toBe(false)
  })

  it("rejects a booking option provider that carries a user ID", () => {
    expect(
      appointmentBookingOptionsSchema.safeParse({
        data: {
          branches: [],
          providers: [
            {
              id: providerId,
              name: "د. تجريبي",
              isSelf: true,
              userId: patientId,
            },
          ],
          services: [],
          rooms: [],
        },
      }).success,
    ).toBe(false)
  })

  it("exposes booking options without contact, price or medical fields", () => {
    const options = {
      data: {
        branches: [{ id: branchId, name: "الفرع الرئيسي" }],
        providers: [{ id: providerId, name: "د. تجريبي", isSelf: true }],
        services: [
          { id: serviceId, nameAr: "كشف", nameEn: null, durationMin: 30 },
        ],
        rooms: [{ id: roomId, branchId, name: "غرفة 1" }],
      },
    }
    expect(appointmentBookingOptionsSchema.parse(options)).toEqual(options)
    expect(
      appointmentBookingOptionsSchema.safeParse({
        data: {
          ...options.data,
          services: [
            {
              id: serviceId,
              nameAr: "كشف",
              nameEn: null,
              durationMin: 30,
              pricePiastres: 125050,
            },
          ],
        },
      }).success,
    ).toBe(false)
    expect(
      appointmentBookingOptionsSchema.safeParse({
        data: {
          ...options.data,
          providers: [
            {
              id: providerId,
              name: "د. تجريبي",
              isSelf: true,
              phoneE164: "+201000000000",
            },
          ],
        },
      }).success,
    ).toBe(false)
  })
})
