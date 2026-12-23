import type { TenantContext } from "../../lib/tenancy.ts"
import {
  type IcdSearchQuery,
  type IcdSearchResult,
  searchIcdCodes,
} from "./repo.ts"

export function createIcdService() {
  return {
    search(
      scope: TenantContext,
      query: IcdSearchQuery,
    ): Promise<IcdSearchResult> {
      return searchIcdCodes(scope, query)
    },
  }
}
