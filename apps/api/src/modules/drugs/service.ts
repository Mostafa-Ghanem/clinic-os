import { AppError } from "../../lib/http.ts"
import type { TenantContext } from "../../lib/tenancy.ts"
import {
  type DrugSearchQuery,
  type DrugSearchResult,
  searchDrugs,
} from "./repo.ts"

export function createDrugsService() {
  return {
    search(
      scope: TenantContext,
      query: DrugSearchQuery,
    ): Promise<DrugSearchResult> {
      if (scope.role !== "owner" && scope.role !== "doctor") {
        throw new AppError("FORBIDDEN")
      }
      return searchDrugs(scope, query)
    },
  }
}
