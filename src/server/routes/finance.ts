import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db.ts";
import { requireAuth, getAuth } from "../auth.ts";
import { recordAudit } from "../audit.ts";
import { getAccounts, getHoldings, getOverview, getTransactions } from "../../core/analytics.ts";
import { importTransactionsCsv, ImportError, parseDollarToCents } from "../csv.ts";

const ts = (column: string): string =>
  "CASE WHEN " + column + " IS NULL THEN NULL ELSE to_char(" + column + " AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\".\"MS\"Z\"') END";

function invalid(reply: FastifyReply, message: string) {
  return reply.code(400).send({ error: "invalid_request", message });
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function csvErrorMessage(error: unknown): string | null {
  if (error instanceof ImportError) return error.message;
  if (error instanceof Error && (error.message.startsWith("CSV") || error.message.startsWith("Row ") || error.message.startsWith("Could not parse"))) {
    return error.message;
  }
  return null;
}

export function registerFinanceRoutes(app: FastifyInstance, db: Db, config: AppConfig): void {
  const auth = requireAuth(db, config);

  app.get("/api/overview", { preHandler: auth }, async () => getOverview(db));

  app.get("/api/accounts", { preHandler: auth }, async () => ({ accounts: await getAccounts(db) }));

  app.get("/api/investments", { preHandler: auth }, async () => getHoldings(db));

  const txQuery = z.object({
    fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    accountId: z.string().trim().min(1).max(120).optional(),
    category: z.string().trim().min(1).max(80).optional(),
    search: z.string().trim().min(1).max(120).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional()
  });

  app.get("/api/transactions", { preHandler: auth }, async (request, reply) => {
    const parsed = txQuery.safeParse(request.query ?? {});
    if (!parsed.success) return invalid(reply, parsed.error.issues.map((i) => i.message).join("; "));
    const transactions = await getTransactions(db, { ...parsed.data, limit: parsed.data.limit ?? 50 });
    return reply.send({ transactions });
  });

  const auditQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).optional() });

  app.get("/api/audit", { preHandler: auth }, async (request, reply) => {
    const parsed = auditQuery.safeParse(request.query ?? {});
    if (!parsed.success) return invalid(reply, "limit must be an integer between 1 and 200");
    const limit = parsed.data.limit ?? 50;
    const rows = await db.query<{
      id: string;
      action: string;
      targetType: string | null;
      targetId: string | null;
      metadata: unknown;
      createdAt: string;
    }>(
      `SELECT id::text AS id, action, target_type AS "targetType", target_id AS "targetId",
              metadata, ${ts("created_at")} AS "createdAt"
         FROM audit_events
        ORDER BY created_at DESC, id DESC
        LIMIT $1`,
      [limit]
    );
    return reply.send({
      events: rows.map((row) => ({
        id: Number(row.id),
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        metadata: parseJsonObject(row.metadata),
        createdAt: row.createdAt
      }))
    });
  });

  const manualAccountInput = z.object({
    name: z.string().trim().min(1).max(80),
    institutionName: z.string().trim().min(1).max(80),
    type: z.enum(["depository", "credit", "loan", "other"]),
    currentBalance: z.string().trim().min(1).max(40),
    mask: z.string().trim().regex(/^\d{1,4}$/).optional()
  });

  app.post("/api/accounts/manual", { preHandler: auth }, async (request, reply) => {
    const parsed = manualAccountInput.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, parsed.error.issues.map((i) => i.message).join("; "));
    const input = parsed.data;
    const balanceCents = parseDollarToCents(input.currentBalance);
    if (balanceCents === null) return invalid(reply, "currentBalance must be a valid dollar amount");
    const isLiability = input.type === "credit" || input.type === "loan";
    if (isLiability && balanceCents < 0) return invalid(reply, "Credit and loan balances cannot be negative");

    const authInfo = getAuth(request);
    const accountId = "acct_manual_" + randomUUID();
    let connectionId = "";

    await db.transaction(async (tx) => {
      const existing = await tx.query<{ id: string }>(
        "SELECT id FROM connections WHERE provider = 'manual' AND lower(institution_name) = lower($1) ORDER BY created_at LIMIT 1",
        [input.institutionName]
      );
      if (existing[0]) {
        connectionId = existing[0].id;
      } else {
        connectionId = "con_manual_" + randomUUID();
        await tx.query(
          `INSERT INTO connections (id, institution_name, provider, auth_method, read_only, status, products, last_synced_at)
           VALUES ($1, $2, 'manual', 'manual', true, 'connected', 'manual', now())`,
          [connectionId, input.institutionName]
        );
      }
      await tx.query(
        `INSERT INTO accounts (id, connection_id, name, type, mask, current_balance_cents, is_liability)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [accountId, connectionId, input.name, input.type, input.mask ?? null, balanceCents, isLiability]
      );
      await tx.query(
        "INSERT INTO audit_events (user_id, action, target_type, target_id, metadata) VALUES ($1, 'account.manual.created', 'account', $2, $3::jsonb)",
        [authInfo.user.id, accountId, JSON.stringify({ name: input.name, institutionName: input.institutionName, type: input.type })]
      );
    });

    return reply.code(201).send({
      account: { id: accountId, name: input.name, institutionName: input.institutionName, type: input.type, currentBalance: balanceCents / 100, isLiability }
    });
  });

  const importInput = z.object({
    accountId: z.string().trim().min(1).max(120),
    csv: z.string().min(1).max(2_000_000)
  });

  app.post("/api/imports/transactions", { preHandler: auth }, async (request, reply) => {
    const parsed = importInput.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, parsed.error.issues.map((i) => i.message).join("; "));
    const authInfo = getAuth(request);
    try {
      const result = await importTransactionsCsv(db, parsed.data.accountId, parsed.data.csv);
      await recordAudit(db, {
        userId: authInfo.user.id,
        action: "transactions.imported",
        targetType: "account",
        targetId: parsed.data.accountId,
        metadata: { ...result, source: "csv" }
      });
      return reply.send(result);
    } catch (error) {
      const message = csvErrorMessage(error);
      if (message) return reply.code(400).send({ error: "import_failed", message });
      request.log.error({ err: error }, "CSV import failed");
      return reply.code(500).send({ error: "import_failed", message: "The import could not be completed." });
    }
  });
}
