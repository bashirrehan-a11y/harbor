import fs from "node:fs";
import path from "node:path";
import type { Db } from "./db.ts";

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(db: Db, migrationsDir: string): Promise<MigrationResult> {
  const dir = path.resolve(migrationsDir);
  if (!fs.existsSync(dir)) {
    throw new Error("Migrations directory not found: " + dir);
  }

  await db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())"
  );

  const files = fs
    .readdirSync(dir)
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();

  const existingRows = await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
  const existing = new Set(existingRows.map((row) => row.name));
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const file of files) {
    if (existing.has(file)) {
      skipped.push(file);
      continue;
    }
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    });
    applied.push(file);
  }

  return { applied, skipped };
}
