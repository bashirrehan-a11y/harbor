import "dotenv/config";
import { loadConfig } from "./config.ts";
import { Db } from "./db.ts";
import { runMigrations } from "./migrations.ts";
import { seedDemoData } from "./seed.ts";
import { buildApp } from "./app.ts";
import { HttpPlaidClient } from "./plaid/client.ts";
import { PlaidService } from "./plaid/service.ts";
import { HttpSnapTradeClient } from "./snaptrade/client.ts";
import { SnapTradeService } from "./snaptrade/service.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const db = await Db.open({ databaseUrl: config.database.url, pgliteDir: config.database.pgliteDir });
  try {
    await runMigrations(db, config.database.migrationsDir);
    if (config.seedDemo) {
      const seeded = await seedDemoData(db);
      if (seeded && config.isProduction) {
        console.warn("Demo data was seeded in a production process. Set SEED_DEMO=false for live use.");
      }
    }

    let plaidService: PlaidService | null = null;
    if (config.plaid && config.tokenEncryptionKey) {
      plaidService = new PlaidService({
        db,
        client: new HttpPlaidClient({
          clientId: config.plaid.clientId,
          secret: config.plaid.secret,
          baseUrl: config.plaid.baseUrl
        }),
        tokenEncryptionKey: config.tokenEncryptionKey,
        appName: config.appName,
        appUrl: config.appUrl
      });
    }

    let snapTradeService: SnapTradeService | null = null;
    if (config.snapTrade) {
      snapTradeService = new SnapTradeService({
        db,
        client: new HttpSnapTradeClient({
          clientId: config.snapTrade.clientId,
          consumerKey: config.snapTrade.consumerKey,
          baseUrl: config.snapTrade.baseUrl
        }),
        appUrl: config.appUrl
      });
    }

    const app = await buildApp({ db, config, plaid: plaidService, snapTrade: snapTradeService });
    await app.listen({ host: config.host, port: config.port });
    app.log.info(
      {
        authMode: config.authMode,
        database: db.driver,
        llmProvider: config.llm.provider,
        llmMode: config.llm.mode,
        plaidConfigured: Boolean(plaidService),
        plaidEnvironment: config.plaid?.environment ?? null,
        snapTradeConfigured: Boolean(snapTradeService),
        advisorMode: config.advisorService.url ? "remote" : "in-process",
        seedDemo: config.seedDemo,
        appUrl: config.appUrl
      },
      "Harbor API listening on " + config.host + ":" + config.port
    );

    const shutdown = async (signal: string): Promise<void> => {
      app.log.info({ signal }, "Shutting down");
      await app.close();
      await db.close();
      process.exit(0);
    };
    process.once("SIGINT", () => void shutdown("SIGINT"));
    process.once("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    console.error("Harbor failed to start:", error);
    await db.close().catch(() => undefined);
    process.exitCode = 1;
  }
}

void main();
