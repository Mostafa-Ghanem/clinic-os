import { drizzleAdapter } from "@better-auth/drizzle-adapter"
import type { Transaction } from "@clinic-os/db/db"
import {
  accounts,
  sessions,
  users,
  verifications,
} from "@clinic-os/db/schema/auth"
import { betterAuth } from "better-auth"
import { isAPIError } from "better-auth/api"
import { v7 as uuidv7 } from "uuid"
import { AppError } from "../../lib/http.ts"

export interface AuthConfig {
  readonly trustedOrigin: string
  readonly secret: string
}

export interface CreateIdentityInput {
  readonly name: string
  readonly email: string
  readonly password: string
}

export interface SignInInput {
  readonly email: string
  readonly password: string
}

export interface Identity {
  readonly id: string
  readonly email: string
}

export interface SessionIdentity {
  readonly userId: string
  readonly email: string
}

export interface SignInResult {
  readonly userId: string
  readonly cookies: readonly string[]
}

export interface TerminateResult {
  readonly cookies: readonly string[]
}

function createAuth(
  tx: Transaction,
  config: AuthConfig,
  onUserCreated?: (identity: Identity) => void,
  managedClinicId?: string,
) {
  const secure = new URL(config.trustedOrigin).protocol === "https:"
  // The binding is written only by the identity insert itself; it is never updated later.
  const databaseHooks =
    onUserCreated === undefined && managedClinicId === undefined
      ? undefined
      : {
          user: {
            create: {
              ...(managedClinicId === undefined
                ? {}
                : {
                    async before(user: Record<string, unknown>) {
                      return { data: { ...user, managedClinicId } }
                    },
                  }),
              async after(user: {
                readonly id: string
                readonly email: string
              }) {
                onUserCreated?.({ id: user.id, email: user.email })
              },
            },
          },
        }

  return betterAuth({
    basePath: "/v1/auth",
    baseURL: config.trustedOrigin,
    trustedOrigins: [config.trustedOrigin],
    secret: config.secret,
    // Its free-text lines would bypass the structured request log.
    logger: { disabled: true },
    database: drizzleAdapter(tx.orm, {
      provider: "pg",
      schema: {
        user: users,
        session: sessions,
        account: accounts,
        verification: verifications,
      },
      transaction: false,
    }),
    emailAndPassword: {
      enabled: true,
      autoSignIn: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 7 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      cookieCache: { enabled: false },
    },
    user: {
      additionalFields: {
        managedClinicId: { type: "string", required: false, input: false },
      },
    },
    advanced: {
      database: { generateId: () => uuidv7() },
      useSecureCookies: secure,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: "lax",
        secure,
      },
    },
    ...(databaseHooks === undefined ? {} : { databaseHooks }),
  })
}

// managedClinicId binds a new identity to one clinic. Only the dedicated managed invite flow passes it.
export async function createIdentity(
  tx: Transaction,
  config: AuthConfig,
  input: CreateIdentityInput,
  managedClinicId?: string,
): Promise<Identity> {
  let createdIdentity: Identity | undefined
  const auth = createAuth(
    tx,
    config,
    (identity) => {
      createdIdentity = identity
    },
    managedClinicId,
  )

  await auth.api.signUpEmail({ body: input })
  if (createdIdentity === undefined) {
    throw new AppError("CONFLICT")
  }
  return createdIdentity
}

export async function signIn(
  tx: Transaction,
  config: AuthConfig,
  body: SignInInput,
  headers: Headers,
): Promise<SignInResult> {
  const auth = createAuth(tx, config)
  let response: Response
  try {
    response = await auth.api.signInEmail({ body, headers, asResponse: true })
  } catch (error) {
    if (isAPIError(error) && error.statusCode === 401) {
      throw new AppError("UNAUTHENTICATED")
    }
    throw error
  }

  if (response.status === 401) {
    throw new AppError("UNAUTHENTICATED")
  }
  if (!response.ok) {
    throw new Error("Better Auth sign-in failed")
  }

  const payload: unknown = await response.json()
  if (
    typeof payload !== "object" ||
    payload === null ||
    !("user" in payload) ||
    typeof payload.user !== "object" ||
    payload.user === null ||
    !("id" in payload.user) ||
    typeof payload.user.id !== "string"
  ) {
    throw new Error("Better Auth sign-in response did not include a user ID")
  }

  return {
    userId: payload.user.id,
    cookies: response.headers.getSetCookie(),
  }
}

export async function readSession(
  tx: Transaction,
  config: AuthConfig,
  headers: Headers,
): Promise<SessionIdentity | null> {
  const session = await createAuth(tx, config).api.getSession({ headers })
  return session === null
    ? null
    : { userId: session.user.id, email: session.user.email }
}

export async function terminate(
  tx: Transaction,
  config: AuthConfig,
  headers: Headers,
): Promise<TerminateResult> {
  const response = await createAuth(tx, config).api.signOut({
    headers,
    asResponse: true,
  })
  if (!response.ok) {
    throw new Error("Better Auth sign-out failed")
  }
  return { cookies: response.headers.getSetCookie() }
}
