import { z } from "zod";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db.ts";
import { getAuth, requireAuth } from "../auth.ts";
import { recordAudit } from "../audit.ts";
import { isoTimestamp } from "../sqlTime.ts";
import { PLAID_TARGETS } from "../plaid/targets.ts";
import type { PlaidService } from "../plaid/service.ts";
import { PlaidServiceError } from "../plaid/service.ts";
import type { SnapTradeService } from "../snaptrade/service.ts";
import { SnapTradeServiceError } from "../snaptrade/service.ts";
import type { ConnectionView, PlaidTargetView } from "../../shared/types.ts";

const PLAID_POLICY =
  "OAuth/Hosted Link only. Read-only products: Transactions or Investments, with balances from Accounts. No Auth, Identity, Transfer, Payment Initiation, or credential-sharing flows.";
const SNAPTRADE_POLICY = "Personal read-only connection for Fidelity only. No trade scope and no trading tools.";

function failure(reply: FastifyReply, error: unknown) {
  if (error instanceof PlaidServiceError || error instanceof SnapTradeServiceError) {
    reply.code(error.status).send({ error: error.code, message: error.message });
    return;
  }
  reply.code(500).send({ error: "internal_error", message: "The connection request could not be completed." });
}

export function registerConnectionRoutes(
  app: FastifyInstance,
  db: Db,
  config: AppConfig,
  plaid: PlaidService | null,
  snapTrade: SnapTradeService | null
): void {
  const auth = requireAuth(db, config);

  app.get("/api/connections", { preHandler: auth }, async () => {
    const rows = await db.query<{
      id: string;
      institutionName: string;
      institutionId: string | null;
      targetKey: string | null;
      provider: string;
      authMethod: string;
      readOnly: boolean;
      status: string;
      products: string;
      lastSyncedAt: string | null;
      lastSyncError: string | null;
      createdAt: string;
      accountCount: number;
    }>(
      `SELECT c.id, c.institution_name AS "institutionName", c.institution_id AS "institutionId",
              c.target_key AS "targetKey", c.provider, c.auth_method AS "authMethod",
              c.read_only AS "readOnly", c.status, c.products,
              ${isoTimestamp("c.last_synced_at")} AS "lastSyncedAt",
              c.last_sync_error AS "lastSyncError",
              ${isoTimestamp("c.created_at")} AS "createdAt",
              (SELECT COUNT(*)::int FROM accounts a WHERE a.connection_id = c.id) AS "accountCount"
         FROM connections c
        ORDER BY c.institution_name, c.provider`
    );
    const connections: ConnectionView[] = rows.map((row) => ({
      id: row.id,
      institutionName: row.institutionName,
      institutionId: row.institutionId,
      targetKey: row.targetKey,
      provider: row.provider,
      authMethod: row.authMethod,
      readOnly: row.readOnly,
      status: row.status,
      products: row.products.split(",").map((p) => p.trim()).filter(Boolean),
      lastSyncedAt: row.lastSyncedAt,
      lastSyncError: row.lastSyncError,
      createdAt: row.createdAt,
      accountCount: row.accountCount
    }));

    let plaidTargets: PlaidTargetView[];
    if (plaid) {
      plaidTargets = await plaid.listTargetStatuses();
    } else {
      plaidTargets = PLAID_TARGETS.map((target) => ({
        key: target.key,
        label: target.label,
        productDescription: target.productDescription,
        connected: false,
        connectionId: null,
        connectionStatus: null,
        institutionName: null,
        lastSyncedAt: null
      }));
    }

    return {
      connections,
      providerReadiness: {
        plaidConfigured: Boolean(plaid),
        snapTradeConfigured: Boolean(snapTrade),
        plaidPolicy: PLAID_POLICY,
        snapTradePolicy: SNAPTRADE_POLICY
      },
      plaidTargets
    };
  });

  const startInput = z.object({ targetKey: z.string().trim().min(1).max(40) });

  app.post("/api/connections/plaid/start", { preHandler: auth }, async (request, reply) => {
    if (!plaid) {
      return reply.code(503).send({ error: "plaid_not_configured", message: "Plaid is not configured on this server." });
    }
    const parsed = startInput.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "A valid institution target is required." });
    const authInfo = getAuth(request);
    try {
      const result = await plaid.startLink(authInfo.user.id, parsed.data.targetKey);
      return reply.code(201).send(result);
    } catch (error) {
      request.log.warn({ err: error, targetKey: parsed.data.targetKey }, "Plaid start failed");
      return failure(reply, error);
    }
  });

  const completeQuery = z.object({ session: z.string().trim().min(1).max(200) });

  app.get("/api/connections/plaid/complete", { preHandler: auth }, async (request, reply) => {
    if (!plaid) {
      return reply.code(503).send({ error: "plaid_not_configured", message: "Plaid is not configured on this server." });
    }
    const parsed = completeQuery.safeParse(request.query ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "A valid Link session is required." });
    const authInfo = getAuth(request);
    try {
      const result = await plaid.completeLink(authInfo.user.id, parsed.data.session);
      if (result.status === "pending") {
        return reply.code(202).send({ status: "pending" });
      }
      return reply.send(result);
    } catch (error) {
      request.log.warn({ err: error }, "Plaid completion failed");
      return failure(reply, error);
    }
  });

  const idParams = z.object({ id: z.string().trim().min(1).max(200) });

  app.post("/api/connections/:id/sync", { preHandler: auth }, async (request, reply) => {
    if (!plaid) {
      return reply.code(503).send({ error: "plaid_not_configured", message: "Plaid is not configured on this server." });
    }
    const parsed = idParams.safeParse(request.params ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "A valid connection id is required." });
    const authInfo = getAuth(request);
    try {
      const summary = await plaid.syncConnection(parsed.data.id);
      await recordAudit(db, {
        userId: authInfo.user.id,
        action: "connection.plaid.synced",
        targetType: "connection",
        targetId: parsed.data.id,
        metadata: { ...summary, trigger: "manual" }
      });
      return reply.send(summary);
    } catch (error) {
      request.log.warn({ err: error }, "Manual Plaid sync failed");
      return failure(reply, error);
    }
  });

  app.delete("/api/connections/:id", { preHandler: auth }, async (request, reply) => {
    if (!plaid) {
      return reply.code(503).send({ error: "plaid_not_configured", message: "Plaid is not configured on this server." });
    }
    const parsed = idParams.safeParse(request.params ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "A valid connection id is required." });
    const authInfo = getAuth(request);
    try {
      const result = await plaid.disconnect(parsed.data.id, authInfo.user.id);
      return reply.send({ status: "disconnected", ...result });
    } catch (error) {
      request.log.warn({ err: error }, "Plaid disconnect failed");
      return failure(reply, error);
    }
  });

  app.post("/api/connections/snaptrade/start", { preHandler: auth }, async (request, reply) => {
    if (!snapTrade) {
      return reply.code(503).send({ error: "snaptrade_not_configured", message: "SnapTrade is not configured on this server." });
    }
    const authInfo = getAuth(request);
    try {
      const result = await snapTrade.startPortal(authInfo.user.id);
      return reply.code(201).send(result);
    } catch (error) {
      request.log.warn({ err: error }, "SnapTrade portal start failed");
      return failure(reply, error);
    }
  });

  app.post("/api/connections/snaptrade/sync", { preHandler: auth }, async (request, reply) => {
    if (!snapTrade) {
      return reply.code(503).send({ error: "snaptrade_not_configured", message: "SnapTrade is not configured on this server." });
    }
    const authInfo = getAuth(request);
    try {
      const summary = await snapTrade.syncFidelity();
      await recordAudit(db, {
        userId: authInfo.user.id,
        action: "connection.snaptrade.synced",
        targetType: "connection",
        targetId: "con_snaptrade_fidelity",
        metadata: { ...summary, trigger: "manual" }
      });
      return reply.send(summary);
    } catch (error) {
      request.log.warn({ err: error }, "SnapTrade sync failed");
      return failure(reply, error);
    }
  });

  app.delete("/api/connections/snaptrade", { preHandler: auth }, async (request, reply) => {
    if (!snapTrade) {
      return reply.code(503).send({ error: "snaptrade_not_configured", message: "SnapTrade is not configured on this server." });
    }
    const authInfo = getAuth(request);
    try {
      const result = await snapTrade.disconnectLocal(authInfo.user.id);
      return reply.send({ status: "disconnected", ...result });
    } catch (error) {
      request.log.warn({ err: error }, "SnapTrade local data removal failed");
      return failure(reply, error);
    }
  });
}
