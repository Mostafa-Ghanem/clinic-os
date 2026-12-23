import { describe, expect, it } from "vitest"
import {
  hasPermission,
  PERMISSIONS,
  type Permission,
  permissionSchema,
  ROLES,
  type Role,
  rolePermissions,
  roleSchema,
} from "./permissions.ts"

const EXPECTED_GRANTS: Readonly<Record<Role, readonly Permission[]>> = {
  owner: [
    "clinic:read",
    "staff:invite",
    "staff:manage",
    "settings:write",
    "schedule:write",
    "services:read",
    "services:write",
    "appointments:read",
    "appointments:write",
    "patients:read",
    "patients:write",
    "medical:read",
    "medical:write",
    "billing:read",
    "billing:write",
    "audit:read",
    "reports:read",
  ],
  doctor: [
    "clinic:read",
    "services:read",
    "appointments:read",
    "patients:read",
    "medical:read",
    "medical:write",
  ],
  secretary: [
    "clinic:read",
    "services:read",
    "appointments:read",
    "appointments:write",
    "patients:read",
    "patients:write",
    "billing:read",
    "billing:write",
  ],
  nurse: ["clinic:read", "appointments:read", "patients:read", "medical:read"],
  accountant: ["clinic:read", "services:read", "billing:read", "billing:write"],
  branch_manager: [
    "clinic:read",
    "services:read",
    "appointments:read",
    "appointments:write",
    "patients:read",
    "billing:read",
  ],
}

const EXPECTED_COUNTS: Readonly<Record<Role, number>> = {
  owner: 17,
  doctor: 6,
  secretary: 8,
  nurse: 4,
  accountant: 4,
  branch_manager: 6,
}

describe("role permissions matrix", () => {
  it("enforces exact grant counts for all 6 roles", () => {
    expect(ROLES).toHaveLength(6)
    expect(PERMISSIONS).toHaveLength(17)

    for (const role of ROLES) {
      expect(rolePermissions[role]).toHaveLength(EXPECTED_COUNTS[role])
    }
  })

  it("evaluates all 102 role × permission combinations against independent expectations", () => {
    let totalChecks = 0

    for (const role of ROLES) {
      const expectedSet = new Set(EXPECTED_GRANTS[role])
      for (const permission of PERMISSIONS) {
        totalChecks += 1
        expect(hasPermission(role, permission)).toBe(
          expectedSet.has(permission),
        )
      }
    }

    expect(totalChecks).toBe(102)
  })

  it("rejects unknown roles and permissions during parsing and denies unknown runtime strings", () => {
    for (const badRole of ["admin", "superadmin", "patient", "", "OWNER"]) {
      expect(roleSchema.safeParse(badRole).success).toBe(false)
      expect(hasPermission(badRole as Role, "clinic:read")).toBe(false)
    }

    for (const badPermission of [
      "clinic:write",
      "staff:delete",
      "admin:all",
      "",
      "MEDICAL:READ",
    ]) {
      expect(permissionSchema.safeParse(badPermission).success).toBe(false)
      expect(hasPermission("owner", badPermission as Permission)).toBe(false)
    }
  })
})
