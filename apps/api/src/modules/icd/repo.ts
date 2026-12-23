import { icd10Codes } from "@clinic-os/db/schema/patient-records"
import { asc, or, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface IcdSearchQuery {
  readonly q: string
  readonly page: number
  readonly pageSize: number
}

export interface IcdCodeDto {
  readonly code: string
  readonly labelEn: string
  readonly labelAr: string | null
}

export interface IcdSearchResult {
  readonly data: readonly IcdCodeDto[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&")
}

export async function searchIcdCodes(
  scope: TenantContext,
  query: IcdSearchQuery,
): Promise<IcdSearchResult> {
  const normalized = query.q.normalize("NFC").trim()
  const escaped = escapeLikePrefix(normalized)
  const upperPrefix = `${escaped.toUpperCase()}%`
  const lowerPrefix = `${escaped.toLowerCase()}%`

  const whereClause = or(
    sql`${icd10Codes.code} LIKE ${upperPrefix} ESCAPE '\\'`,
    sql`${icd10Codes.searchText} LIKE ${lowerPrefix} ESCAPE '\\'`,
    sql`lower(${icd10Codes.labelEn}) LIKE ${lowerPrefix} ESCAPE '\\'`,
  )

  const [countRow] = await scope.orm
    .select({ total: sql<number>`count(*)::int` })
    .from(icd10Codes)
    .where(whereClause)

  const rows = await scope.orm
    .select({
      code: icd10Codes.code,
      labelEn: icd10Codes.labelEn,
      labelAr: icd10Codes.labelAr,
    })
    .from(icd10Codes)
    .where(whereClause)
    .orderBy(asc(icd10Codes.code))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)

  return {
    data: rows.map((row) => ({
      code: row.code,
      labelEn: row.labelEn,
      labelAr: row.labelAr ?? null,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: Number(countRow?.total ?? 0),
  }
}
