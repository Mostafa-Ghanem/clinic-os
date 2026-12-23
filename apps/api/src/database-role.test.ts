import { randomBytes } from "node:crypto"
import { createDatabase, type Database } from "@clinic-os/db/db"
import { createTestDatabase, type TestDatabase } from "@clinic-os/db/test"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { assertNonPrivilegedDbRole } from "./index.ts"

// Real roles, because the danger is in what PostgreSQL lets a login become.
describe("startup database role check", () => {
  let testDb: TestDatabase
  const suffix = randomBytes(6).toString("hex")
  const password = randomBytes(16).toString("hex")
  const roles: string[] = []

  const sql = (text: string) => testDb.admin.query(text)
  const createRole = async (label: string, flags: string) => {
    const name = `clinic_role_${label}_${suffix}`
    await sql(`CREATE ROLE ${name} ${flags}`)
    roles.push(name)
    return name
  }
  const createLogin = async (label: string, flags = "") => {
    const name = await createRole(
      label,
      `LOGIN NOINHERIT ${flags} PASSWORD '${password}'`,
    )
    await sql(`GRANT clinic_app, clinic_auth, clinic_public TO ${name}`)
    return name
  }

  // Runs the check as the given login: a real connection on PostgreSQL, the
  // session authorization on PGlite, which has a single connection. RESET does
  // not restore the superuser there, so it is named.
  const checkAs = async (login: string): Promise<void> => {
    if (testDb.mode === "pglite") {
      await sql(`SET SESSION AUTHORIZATION ${login}`)
      try {
        await assertNonPrivilegedDbRole(testDb.database)
      } finally {
        await sql("SET SESSION AUTHORIZATION postgres")
      }
      return
    }
    const { rows } = await testDb.admin.query<{ name: string }>(
      "SELECT current_database() AS name",
    )
    const adminUrlName = "CLINIC_TEST_ADMIN_URL"
    const url = new URL(process.env[adminUrlName] ?? "")
    url.pathname = `/${rows[0]?.name}`
    url.username = login
    url.password = password
    const database: Database = createDatabase({
      mode: "postgres",
      url: url.toString(),
    })
    try {
      await assertNonPrivilegedDbRole(database)
    } finally {
      await database.close()
    }
  }

  beforeAll(async () => {
    testDb = await createTestDatabase()
  })
  afterAll(async () => {
    if (testDb === undefined) return
    for (const role of roles.reverse()) {
      await sql(`DROP OWNED BY ${role}`)
      await sql(`DROP ROLE ${role}`)
    }
    await testDb.close()
  })

  it("accepts a login that can only become the three clinic roles", async () => {
    await expect(checkAs(await createLogin("plain"))).resolves.toBeUndefined()
  })

  it.each(["SUPERUSER", "BYPASSRLS", "CREATEROLE", "REPLICATION"])(
    "refuses a login with %s",
    async (flag) => {
      const login = await createLogin(flag.toLowerCase(), flag)
      await expect(checkAs(login)).rejects.toThrow("Database role")
    },
  )

  it("refuses a login that can switch to a role hidden behind another role", async () => {
    const powerful = await createRole("powerful", "NOLOGIN BYPASSRLS")
    const between = await createRole("between", "NOLOGIN")
    const login = await createLogin("indirect")
    await sql(`GRANT ${powerful} TO ${between}`)
    await sql(`GRANT ${between} TO ${login}`)
    await expect(checkAs(login)).rejects.toThrow("Database role")
  })

  it("refuses a login in a built-in role that reads all data", async () => {
    const login = await createLogin("reader")
    await sql(`GRANT pg_read_all_data TO ${login}`)
    await expect(checkAs(login)).rejects.toThrow("Database role")
  })

  it("refuses a login that owns a table, since an owner can switch RLS off", async () => {
    const login = await createLogin("owner")
    await sql("CREATE TABLE public.synthetic_owned (id integer)")
    await sql(`ALTER TABLE public.synthetic_owned OWNER TO ${login}`)
    await expect(checkAs(login)).rejects.toThrow("Database role")
    await sql("DROP TABLE public.synthetic_owned")
  })
})
