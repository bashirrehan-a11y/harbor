import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { Db } from "../src/server/db.ts";
import { runMigrations } from "../src/server/migrations.ts";
import { seedDemoData } from "../src/server/seed.ts";
import { getOverview } from "../src/core/analytics.ts";
import { FIXED_NOW } from "./helpers.ts";

test("advisor role grants select on safe views only", async () => {
  const db = await Db.open({ databaseUrl: null, pgliteDir: "memory://" });
  try {
    await db.query("CREATE ROLE harbor_advisor LOGIN");
    await db.query("ALTER ROLE harbor_advisor SET default_transaction_read_only = on");
    await runMigrations(db, path.resolve("migrations"));

    const role = await db.query<{ superuser: boolean; config: string[] | null }>(
      "SELECT rolsuper AS superuser, rolconfig AS config FROM pg_roles WHERE rolname = 'harbor_advisor'"
    );
    assert.equal(role[0]?.superuser, false);
    assert.equal(role[0]?.config?.some((entry) => entry.startsWith("default_transaction_read_only=on")), true);

    const privileges = await db.query<{ viewSelect: boolean; viewInsert: boolean; secretSelect: boolean; baseSelect: boolean; schemaUsage: boolean }>(
      `SELECT has_table_privilege('harbor_advisor', 'advisor_accounts', 'SELECT') AS "viewSelect",
              has_table_privilege('harbor_advisor', 'advisor_accounts', 'INSERT') AS "viewInsert",
              has_table_privilege('harbor_advisor', 'provider_credentials', 'SELECT') AS "secretSelect",
              has_table_privilege('harbor_advisor', 'accounts', 'SELECT') AS "baseSelect",
              has_schema_privilege('harbor_advisor', 'public', 'USAGE') AS "schemaUsage"`
    );
    assert.equal(privileges[0]?.viewSelect, true);
    assert.equal(privileges[0]?.viewInsert, false);
    assert.equal(privileges[0]?.secretSelect, false);
    assert.equal(privileges[0]?.baseSelect, false);
    assert.equal(privileges[0]?.schemaUsage, true);

    // The actual advisor code path must work while acting as the restricted
    // role. This catches any analytics query that accidentally reads a base
    // table (for example the connections table) instead of an advisor_* view.
    await seedDemoData(db, { now: FIXED_NOW });
    await db.query("SET ROLE harbor_advisor");
    const overview = await getOverview(db, { now: FIXED_NOW });
    assert.equal(overview.dataMode, "demo");
    assert.equal(overview.netWorth.netWorth, 183826.23);
    await db.query("RESET ROLE");
  } finally {
    await db.close();
  }
});
