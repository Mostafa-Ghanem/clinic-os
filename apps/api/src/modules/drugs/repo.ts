import { drugs } from "@clinic-os/db/schema/prescriptions"
import type { Id } from "@clinic-os/shared/base"
import { and, asc, isNull, or, sql } from "drizzle-orm"
import type { TenantContext } from "../../lib/tenancy.ts"

export interface DrugSearchQuery {
  readonly q: string
  readonly page: number
  readonly pageSize: number
}

export interface DrugDto {
  readonly id: Id
  readonly nameAr: string
  readonly nameEn: string | null
  readonly form: string
  readonly strength: string
  readonly edaRegNo: string
}

export interface DrugSearchResult {
  readonly data: readonly DrugDto[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
}

function escapeLikePrefix(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&")
}

export async function searchDrugs(
  scope: TenantContext,
  query: DrugSearchQuery,
): Promise<DrugSearchResult> {
  const normalized = query.q.normalize("NFC").trim().toLowerCase()
  const prefix = `${escapeLikePrefix(normalized)}%`

  const whereClause = and(
    isNull(drugs.deletedAt),
    or(
      sql`${drugs.searchText} LIKE ${prefix} ESCAPE '\\'`,
      sql`lower(${drugs.tradeNameEn}) LIKE ${prefix} ESCAPE '\\'`,
      sql`lower(${drugs.edaRegNo}) LIKE ${prefix} ESCAPE '\\'`,
    ),
  )

  const [countRow] = await scope.orm
    .select({ total: sql<number>`count(*)::int` })
    .from(drugs)
    .where(whereClause)

  const rows = await scope.orm
    .select({
      id: drugs.id,
      nameAr: drugs.tradeNameAr,
      nameEn: drugs.tradeNameEn,
      form: drugs.form,
      strength: drugs.strength,
      edaRegNo: drugs.edaRegNo,
    })
    .from(drugs)
    .where(whereClause)
    .orderBy(asc(drugs.edaRegNo), asc(drugs.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)

  return {
    data: rows.map((row) => ({
      id: row.id,
      nameAr: row.nameAr,
      nameEn: row.nameEn ?? null,
      form: row.form,
      strength: row.strength,
      edaRegNo: row.edaRegNo,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total: Number(countRow?.total ?? 0),
  }
}
