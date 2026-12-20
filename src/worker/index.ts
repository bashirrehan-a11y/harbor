import "dotenv/config";
import { loadConfig } from "../server/config.ts";
import { Db } from "../server/db.ts";
import { HttpPlaidClient } from "../server/plaid/client.ts";
import { PlaidService, PlaidServiceError } from "../server/plaid/service.ts";
import { HttpSnapTradeClient } from "../server/snaptrade/client.ts";
import { SnapTradeService, SnapTradeServiceError } from "../server/snaptrade/service.ts";

function log(event: Record<string, unknown>): void {
  console.log(JSON.stringify({ time: new Date().toISOString(), ...event }));
}

function safeError(error: unknown): { code?: string; message: string } {
  if (error instanceof PlaidServiceError || error instanceof SnapTradeServiceError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof Error) return { message: error.message.slice(0, 300) };
  return { message: "Unknown error" };
}

function isAlreadyRunning(error: unknown): boolean {
  return (
    (error instanceof PlaidServiceError && error.code === "sync_in_progress") ||
    (error instanceof SnapTradeServiceError && error.code === "sync_in_progress")
  );
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.database.url) {
    throw new Error("The sync worker requires Postgres via DATABASE_URL. Local PGlite is single-process; use the Sync controls during local development.");
  }
  const plaidConfigured = Boolean(config.plaid && config.tokenEncryptionKey);
  const snapTradeConfigured = Boolean(config.snapTrade);
  if (!plaidConfigured && !snapTradeConfigured) {
    log({ event: "worker.disabled", reason: "Neither Plaid nor SnapTrade is configured" });
    return;
  }

  const db = await Db.open({ databaseUrl: config.database.url, pgliteDir: config.database.pgliteDir });
  const plaid =
    config.plaid && config.tokenEncryptionKey
      ? new PlaidService({
          db,
          client: new HttpPlaidClient({
            clientId: config.plaid.clientId,
            secret: config.plaid.secret,
            baseUrl: config.plaid.baseUrl
          }),
          tokenEncryptionKey: config.tokenEncryptionKey,
          appName: config.appName,
          appUrl: config.appUrl
        })
      : null;
  const snapTrade = config.snapTrade
    ? new SnapTradeService({
        db,
        client: new HttpSnapTradeClient({
          clientId: config.snapTrade.clientId,
          consumerKey: config.snapTrade.consumerKey,
          baseUrl: config.snapTrade.baseUrl
        }),
        appUrl: config.appUrl
      })
    : null;

  let stopped = false;
  let wake: (() => void) | null = null;
  const stop = (): void => {
    stopped = true;
    wake?.();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const once = process.argv.includes("--once");

  try {
    while (!stopped) {
      const connections = await db.query<{ id: string; provider: string }>(
        `SELECT id, provider FROM connections
          WHERE provider IN ('plaid', 'snaptrade')
          ORDER BY last_synced_at ASC NULLS FIRST`
      );
      for (const connection of connections) {
        if (stopped) break;
        if (connection.provider === "plaid" && plaid) {
          try {
            const summary = await plaid.syncConnection(connection.id);
            log({ event: "plaid.synced", connectionId: connection.id, ...summary });
          } catch (error) {
            if (isAlreadyRunning(error)) {
              log({ event: "plaid.sync_skipped", connectionId: connection.id, reason: "already in progress" });
            } else {
              log({ event: "plaid.sync_failed", connectionId: connection.id, error: safeError(error) });
            }
          }
        } else if (connection.provider === "snaptrade" && snapTrade) {
          try {
            const summary = await snapTrade.syncFidelity();
            log({ event: "snaptrade.synced", connectionId: connection.id, ...summary });
          } catch (error) {
            if (isAlreadyRunning(error)) {
              log({ event: "snaptrade.sync_skipped", connectionId: connection.id, reason: "already in progress" });
            } else {
              log({ event: "snaptrade.sync_failed", connectionId: connection.id, error: safeError(error) });
            }
          }
        }
      }
      log({ event: "worker.cycle_complete", connections: connections.length, mode: once ? "once" : "loop" });
      if (once || stopped) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wake = null;
          resolve();
        }, config.syncIntervalSeconds * 1000);
        wake = () => {
          clearTimeout(timer);
          wake = null;
          resolve();
        };
      });
    }
  } finally {
    await db.close();
  }
  log({ event: "worker.stopped" });
}

main().catch((error) => {
  log({ event: "worker.failed", error: safeError(error) });
  process.exitCode = 1;
});
