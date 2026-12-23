import { createHash, randomBytes, randomUUID } from "node:crypto"
import { AppError } from "../../lib/http.ts"
import {
  type LockedAppointment,
  lockAppointment,
} from "../appointments/mutation-repo.ts"
import type { PublishedClinicContext } from "./scope.ts"
import {
  consumeManageToken,
  findManageToken,
  insertManageToken,
  lockManageToken,
} from "./token-repo.ts"

export const digestManageToken = (token: string): Buffer =>
  createHash("sha256").update(token).digest()

function randomManageToken(): string {
  for (;;) {
    const token = randomBytes(32).toString("base64url")
    if (/^[A-Za-z0-9_-]{42}[AQgw]$/.test(token)) return token
  }
}

export async function issueManageToken(
  scope: PublishedClinicContext,
  appointmentId: string,
  expiresAt: string,
  now: string,
  generate: () => string = randomManageToken,
  newId: () => string = randomUUID,
): Promise<string> {
  const token = generate()
  if (!/^[A-Za-z0-9_-]{42}[AQgw]$/.test(token))
    throw new Error("Invalid management token generator")
  await insertManageToken(scope, {
    id: newId(),
    appointmentId,
    digest: digestManageToken(token),
    now,
    expiresAt,
  })
  return token
}

export async function resolveLockedManageToken(
  scope: PublishedClinicContext,
  token: string,
  now: string,
): Promise<{
  tokenId: string
  appointment: LockedAppointment
}> {
  if (!/^[A-Za-z0-9_-]{42}[AQgw]$/.test(token))
    throw new AppError("VALIDATION_ERROR")
  const found = await findManageToken(scope, digestManageToken(token), now)
  if (!found) throw new AppError("VALIDATION_ERROR")
  const appointment = await lockAppointment(scope, found.appointmentId)
  if (
    appointment?.source !== "online" ||
    Date.parse(appointment.startsAt) <= Date.parse(now)
  )
    throw new AppError("VALIDATION_ERROR")
  const locked = await lockManageToken(scope, found.id, now)
  if (!locked || locked.appointmentId !== appointment.id)
    throw new AppError("VALIDATION_ERROR")
  return { tokenId: locked.id, appointment }
}

export { consumeManageToken }
