import path from "node:path";
import { Db } from "../src/server/db.ts";
import { runMigrations } from "../src/server/migrations.ts";
import { seedDemoData } from "../src/server/seed.ts";

// Fixed local-noon date keeps month boundaries and seeded data deterministic.
export const FIXED_NOW = new Date(2026, 11, 19, 12, 0, 0);

export async function openTestDb(options: { seed?: boolean; now?: Date } = {}): Promise<Db> {
  const db = await Db.open({ databaseUrl: null, pgliteDir: "memory://" });
  await runMigrations(db, path.resolve("migrations"));
  if (options.seed !== false) {
    await seedDemoData(db, { now: options.now ?? FIXED_NOW });
  }
  return db;
}
