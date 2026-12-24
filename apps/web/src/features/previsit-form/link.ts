import { ApiError, apiRequest, type ResponseSchema } from "../../lib/client.ts"
import { consumeFragment } from "../account/pages.tsx"

type Parser<T> = {
  safeParse(input: unknown): { success: boolean; data?: T }
}

// The link's secret sits after "#", which the browser never sends. It is read
// once, removed from the address bar, and kept only in memory.
export function takeLinkToken(
  schema: Parser<string>,
  location?: Parameters<typeof consumeFragment>[1],
  replace?: Parameters<typeof consumeFragment>[2],
): string | null {
  return consumeFragment(
    (hash) => {
      const parsed = schema.safeParse(hash.slice(1))
      return parsed.success ? (parsed.data ?? null) : null
    },
    location,
    replace,
  )
}

// A bad, used and expired link must read the same, so the server says only 400.
export type LinkFailure = "invalid" | "taken" | "rateLimited" | "network"

export function linkFailure(error: unknown): LinkFailure {
  if (!(error instanceof ApiError)) return "network"
  if (error.status === 400 || error.status === 404) return "invalid"
  if (error.status === 409) return "taken"
  if (error.status === 429) return "rateLimited"
  return "network"
}

export function postLink<T>(
  path: string,
  schema: ResponseSchema<T>,
  body: unknown,
): Promise<T> {
  return apiRequest(
    path,
    {
      parse(input) {
        if (typeof input !== "object" || input === null || !("data" in input))
          throw new TypeError("Invalid response envelope")
        return schema.parse(input.data)
      },
    },
    { method: "POST", body },
  )
}
