import "dotenv/config";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { runMigrations } from "./migrations.ts";
import { seedDemoData } from "./seed.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const db = await Db.open({ databaseUrl: config.database.url, pgliteDir: config.database.pgliteDir });
  try {
    const migrations = await runMigrations(db, config.database.migrationsDir);
    const seeded = await seedDemoData(db);
    console.log(JSON.stringify({ migrations, seeded }, null, 2));
  } finally {
    await db.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
