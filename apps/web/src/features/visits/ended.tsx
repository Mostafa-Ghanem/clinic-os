import { featureTranslator, type Locale, translate } from "@clinic-os/i18n"
import {
  type AppointmentEnded,
  appointmentEndedSchema,
} from "@clinic-os/shared/appointments"
import { useQuery } from "@tanstack/react-query"
import { apiRequest, formatCairoTime } from "../../lib/client.ts"
import arMessages from "./ar.json" with { type: "json" }
import enMessages from "./en.json" with { type: "json" }

const visitT = featureTranslator(arMessages, enMessages)

export async function getAppointmentEnded(
  clinicId: string,
  appointmentId: string,
  signal?: AbortSignal,
): Promise<AppointmentEnded> {
  const body = await apiRequest(
    `/v1/clinics/${encodeURIComponent(clinicId)}/appointments/${encodeURIComponent(appointmentId)}/ended`,
    appointmentEndedSchema,
    { signal },
  )
  return body.data
}

export function useEnded(
  clinicId: string,
  appointmentId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["appointments", clinicId, "ended", appointmentId],
    queryFn: ({ signal }) =>
      getAppointmentEnded(clinicId, appointmentId, signal),
    enabled,
  })
}

// "Ended by name (role) at time", as the server recorded it.
export function endedText(
  locale: Locale,
  ended: NonNullable<AppointmentEnded>,
): string {
  const who =
    ended.role === null
      ? ended.name
      : `${ended.name} (${translate(locale, `roles.${ended.role}`)})`
  return visitT(locale, "endedBy")
    .replace("{name}", who)
    .replace("{time}", formatCairoTime(ended.at, locale))
}

export function EndedLine({
  locale,
  clinicId,
  appointmentId,
}: {
  readonly locale: Locale
  readonly clinicId: string
  readonly appointmentId: string
}) {
  const { data } = useEnded(clinicId, appointmentId, true)
  return data ? endedText(locale, data) : null
}
