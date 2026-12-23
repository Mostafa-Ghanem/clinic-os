import { z } from "zod"

export const ROLES = [
  "owner",
  "doctor",
  "secretary",
  "nurse",
  "accountant",
  "branch_manager",
] as const

export const PERMISSIONS = [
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
] as const

export const roleSchema = z.enum(ROLES)
export const permissionSchema = z.enum(PERMISSIONS)

export type Role = z.infer<typeof roleSchema>
export type Permission = z.infer<typeof permissionSchema>

export const rolePermissions: Readonly<Record<Role, readonly Permission[]>> =
  Object.freeze({
    owner: Object.freeze([...PERMISSIONS]),
    doctor: Object.freeze([
      "clinic:read",
      "services:read",
      "appointments:read",
      "patients:read",
      "medical:read",
      "medical:write",
    ] as const),
    secretary: Object.freeze([
      "clinic:read",
      "services:read",
      "appointments:read",
      "appointments:write",
      "patients:read",
      "patients:write",
      "billing:read",
      "billing:write",
    ] as const),
    nurse: Object.freeze([
      "clinic:read",
      "appointments:read",
      "patients:read",
      "medical:read",
    ] as const),
    accountant: Object.freeze([
      "clinic:read",
      "services:read",
      "billing:read",
      "billing:write",
    ] as const),
    branch_manager: Object.freeze([
      "clinic:read",
      "services:read",
      "appointments:read",
      "appointments:write",
      "patients:read",
      "billing:read",
    ] as const),
  })

const permissionLookup: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  owner: new Set(rolePermissions.owner),
  doctor: new Set(rolePermissions.doctor),
  secretary: new Set(rolePermissions.secretary),
  nurse: new Set(rolePermissions.nurse),
  accountant: new Set(rolePermissions.accountant),
  branch_manager: new Set(rolePermissions.branch_manager),
}

export function hasPermission(role: Role, permission: Permission): boolean {
  if (!Object.hasOwn(permissionLookup, role)) {
    return false
  }
  return permissionLookup[role].has(permission)
}
