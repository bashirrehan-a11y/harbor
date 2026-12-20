import "dotenv/config";
import { loadAdvisorServiceConfig } from "../server/config.ts";
import { Db } from "../server/db.ts";
import { buildAdvisorService } from "./app.ts";

async function main(): Promise<void> {
  const config = loadAdvisorServiceConfig();
  const token = config.token;
  const databaseUrl = config.databaseUrl;

  // If a shared environment leaks DATABASE_URL into this process, refuse to
  // start when it would connect as the same role as the advisor connection.
  const appDatabaseUrl = process.env.DATABASE_URL?.trim();
  if (appDatabaseUrl) {
    try {
      const appUrl = new URL(appDatabaseUrl);
      const advisorUrl = new URL(databaseUrl);
      if (appUrl.username && appUrl.username === advisorUrl.username) {
        throw new Error("ADVISOR_DATABASE_URL must use a distinct, read-only database role, not the app's DATABASE_URL role.");
      }
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error("ADVISOR_DATABASE_URL must be a valid Postgres URL.");
      }
      throw error;
    }
  }

  const db = await Db.open({ databaseUrl, pgliteDir: "" });
  try {
    const state = await db.query<{ readOnly: string; superuser: boolean | null }>(
      `SELECT current_setting('transaction_read_only') AS "readOnly",
              (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`
    );
    if (state[0]?.readOnly !== "on") {
      throw new Error("The advisor database role is not read-only. Set default_transaction_read_only = on on the advisor role.");
    }
    if (state[0]?.superuser) {
      throw new Error("The advisor database role must not be a superuser.");
    }

    const app = buildAdvisorService({
      db,
      llm: config.llm,
      token,
      logger:
        config.nodeEnv === "test"
          ? false
          : { level: config.logLevel, redact: ["req.headers.authorization"] }
    });
    await app.listen({ host: config.host, port: config.port });
    const shutdown = async (): Promise<void> => {
      await app.close();
      await db.close();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown());
    process.once("SIGTERM", () => void shutdown());
  } catch (error) {
    await db.close().catch(() => undefined);
    throw error;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Advisor service failed to start");
  process.exitCode = 1;
});
