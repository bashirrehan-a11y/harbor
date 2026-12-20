import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../config.ts";
import type { Db } from "../db.ts";
import { getAuth, requireAuth } from "../auth.ts";
import { recordAudit } from "../audit.ts";
import type { AdvisorRunner } from "../../advisor/runner.ts";
import { LlmError } from "../../advisor/llm.ts";
import { isoTimestamp } from "../sqlTime.ts";
import type {
  AdvisorConversationResponse,
  AdvisorMessageView,
  AdvisorRunView,
  AdvisorStatusResponse,
  ToolCallSummary
} from "../../shared/types.ts";

const SUGGESTED_PROMPTS = [
  "Where did my money go last month?",
  "How is my net worth trending?",
  "Am I on track for my emergency fund?",
  "How should I think about my investment allocation?"
];

function parseToolCalls(value: unknown): ToolCallSummary[] {
  let parsed: unknown = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is ToolCallSummary => Boolean(item && typeof item === "object" && typeof (item as ToolCallSummary).name === "string"));
}

async function hasActiveConsent(db: Db, userId: string, provider: string, model: string): Promise<{ granted: boolean; at: string | null }> {
  const rows = await db.query<{ at: string }>(
    `SELECT ${isoTimestamp("granted_at")} AS at
       FROM llm_consents
      WHERE user_id = $1 AND provider = $2 AND model = $3 AND revoked_at IS NULL
      ORDER BY granted_at DESC
      LIMIT 1`,
    [userId, provider, model]
  );
  return { granted: rows.length > 0, at: rows[0]?.at ?? null };
}

async function statusFor(db: Db, config: AppConfig, userId: string): Promise<AdvisorStatusResponse> {
  const isLive = config.llm.mode === "live";
  const consent = isLive ? await hasActiveConsent(db, userId, config.llm.provider, config.llm.model) : { granted: false, at: null };
  return {
    provider: config.llm.provider,
    providerLabel: config.llm.label,
    model: config.llm.model,
    mode: config.llm.mode,
    isLive,
    consentRequired: isLive,
    consentGranted: consent.granted,
    consentAt: consent.at,
    suggestedPrompts: SUGGESTED_PROMPTS
  };
}

async function findConversation(db: Db, userId: string): Promise<{ id: string } | null> {
  const rows = await db.query<{ id: string }>(
    "SELECT id FROM advisor_conversations WHERE user_id = $1 ORDER BY updated_at DESC, created_at DESC LIMIT 1",
    [userId]
  );
  return rows[0] ?? null;
}

async function loadConversation(db: Db, conversationId: string): Promise<AdvisorMessageView[]> {
  const messageRows = await db.query<{
    id: string;
    role: "user" | "assistant";
    content: string;
    createdAt: string;
  }>(
    `SELECT id, role, content, ${isoTimestamp("created_at")} AS "createdAt"
       FROM advisor_messages
      WHERE conversation_id = $1
      ORDER BY created_at ASC, id ASC`,
    [conversationId]
  );

  const runRows = await db.query<{
    id: string;
    assistantMessageId: string | null;
    provider: string;
    model: string;
    mode: "live" | "offline";
    status: "ok" | "error";
    toolCalls: unknown;
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
    durationMs: number | null;
    createdAt: string;
  }>(
    `SELECT id, assistant_message_id AS "assistantMessageId", provider, model, mode, status,
            tool_calls AS "toolCalls", input_tokens AS "inputTokens", output_tokens AS "outputTokens",
            total_tokens AS "totalTokens", duration_ms AS "durationMs", ${isoTimestamp("created_at")} AS "createdAt"
       FROM advisor_runs
      WHERE conversation_id = $1
      ORDER BY created_at ASC, id ASC`,
    [conversationId]
  );

  const runByMessage = new Map<string, AdvisorRunView>();
  for (const row of runRows) {
    if (!row.assistantMessageId) continue;
    runByMessage.set(row.assistantMessageId, {
      id: row.id,
      provider: row.provider,
      model: row.model,
      mode: row.mode,
      status: row.status,
      toolCalls: parseToolCalls(row.toolCalls),
      inputTokens: row.inputTokens === null ? null : Number(row.inputTokens),
      outputTokens: row.outputTokens === null ? null : Number(row.outputTokens),
      totalTokens: row.totalTokens === null ? null : Number(row.totalTokens),
      durationMs: row.durationMs === null ? null : Number(row.durationMs),
      createdAt: row.createdAt
    });
  }

  return messageRows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    createdAt: row.createdAt,
    run: row.role === "assistant" ? runByMessage.get(row.id) ?? null : null
  }));
}

function failureMessage(error: unknown): string {
  if (error instanceof LlmError) {
    if (error.status === 429) return "The advisor provider is rate-limited. Try again shortly.";
    if (error.status === 401 || error.status === 403) return "The advisor provider rejected the server's credentials. Check the server configuration.";
  }
  return "The advisor provider could not complete the request. Try again shortly.";
}

export function registerAdvisorRoutes(
  app: FastifyInstance,
  db: Db,
  config: AppConfig,
  runner: AdvisorRunner
): void {
  const auth = requireAuth(db, config);

  app.get("/api/advisor/status", { preHandler: auth }, async (request) => {
    const authInfo = getAuth(request);
    return statusFor(db, config, authInfo.user.id);
  });

  app.post("/api/advisor/consent", { preHandler: auth }, async (request, reply) => {
    const authInfo = getAuth(request);
    if (config.llm.mode !== "live") {
      return reply.code(400).send({ error: "consent_not_required", message: "The local demo advisor does not send data to an LLM provider." });
    }
    const consentId = "consent_" + randomUUID();
    await db.transaction(async (tx) => {
      await tx.query("UPDATE llm_consents SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [authInfo.user.id]);
      await tx.query(
        "INSERT INTO llm_consents (id, user_id, provider, model, scope) VALUES ($1, $2, $3, $4, $5)",
        [consentId, authInfo.user.id, config.llm.provider, config.llm.model, "conversation-and-selected-financial-context"]
      );
      await tx.query(
        "INSERT INTO audit_events (user_id, action, target_type, target_id, metadata) VALUES ($1, 'advisor.consent.granted', 'llm_consent', $2, $3::jsonb)",
        [authInfo.user.id, consentId, JSON.stringify({ provider: config.llm.provider, model: config.llm.model, mode: config.llm.mode })]
      );
    });
    return statusFor(db, config, authInfo.user.id);
  });

  app.delete("/api/advisor/consent", { preHandler: auth }, async (request) => {
    const authInfo = getAuth(request);
    await db.query("UPDATE llm_consents SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [authInfo.user.id]);
    await recordAudit(db, {
      userId: authInfo.user.id,
      action: "advisor.consent.revoked",
      targetType: "llm_consent",
      metadata: { provider: config.llm.provider, model: config.llm.model }
    });
    return statusFor(db, config, authInfo.user.id);
  });

  app.get("/api/advisor/messages", { preHandler: auth }, async (request): Promise<AdvisorConversationResponse> => {
    const authInfo = getAuth(request);
    const conversation = await findConversation(db, authInfo.user.id);
    if (!conversation) return { conversationId: null, messages: [] };
    return { conversationId: conversation.id, messages: await loadConversation(db, conversation.id) };
  });

  const messageInput = z.object({ content: z.string().trim().min(1).max(4000) });

  app.post(
    "/api/advisor/messages",
    { preHandler: auth, config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const parsed = messageInput.safeParse(request.body ?? {});
      if (!parsed.success) return reply.code(400).send({ error: "invalid_request", message: "Message must be 1-4000 characters." });
      const content = parsed.data.content;
      const authInfo = getAuth(request);
      const userId = authInfo.user.id;
      const status = await statusFor(db, config, userId);
      if (status.consentRequired && !status.consentGranted) {
        return reply.code(403).send({ error: "llm_consent_required", message: "Confirm LLM data sharing before using the live advisor." });
      }

      let conversation = await findConversation(db, userId);
      const now = new Date();
      if (!conversation) {
        const id = "conv_" + randomUUID();
        await db.query(
          "INSERT INTO advisor_conversations (id, user_id, title, created_at, updated_at) VALUES ($1, $2, $3, $4::timestamptz, $4::timestamptz)",
          [id, userId, content.slice(0, 80), now.toISOString()]
        );
        conversation = { id };
      } else {
        await db.query("UPDATE advisor_conversations SET updated_at = $2::timestamptz WHERE id = $1", [conversation.id, now.toISOString()]);
      }

      const userMessageId = "msg_" + randomUUID();
      await db.query(
        "INSERT INTO advisor_messages (id, conversation_id, role, content, created_at) VALUES ($1, $2, 'user', $3, $4::timestamptz)",
        [userMessageId, conversation.id, content, now.toISOString()]
      );

      const historyRows = await db.query<{ role: "user" | "assistant"; content: string }>(
        `SELECT role, content FROM (
            SELECT role, content, created_at, id
              FROM advisor_messages
             WHERE conversation_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT 12
          ) recent
          ORDER BY created_at ASC, id ASC`,
        [conversation.id]
      );

      const startedAt = Date.now();
      try {
        const result = await runner.run(historyRows);
        const assistantNow = new Date(Math.max(Date.now(), now.getTime() + 1));
        const assistantId = "msg_" + randomUUID();
        const runId = "run_" + randomUUID();
        const assistantIso = assistantNow.toISOString();

        await db.query(
          "INSERT INTO advisor_messages (id, conversation_id, role, content, created_at) VALUES ($1, $2, 'assistant', $3, $4::timestamptz)",
          [assistantId, conversation.id, result.content, assistantIso]
        );
        await db.query(
          `INSERT INTO advisor_runs (id, conversation_id, user_id, assistant_message_id, provider, model, mode, status, tool_calls, input_tokens, output_tokens, total_tokens, duration_ms, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'ok', $8::jsonb, $9, $10, $11, $12, $13::timestamptz)`,
          [
            runId,
            conversation.id,
            userId,
            assistantId,
            result.provider,
            result.model,
            result.mode,
            JSON.stringify(result.toolCalls),
            result.usage.inputTokens,
            result.usage.outputTokens,
            result.usage.totalTokens,
            result.durationMs,
            assistantIso
          ]
        );
        await db.query("UPDATE advisor_conversations SET updated_at = $2::timestamptz WHERE id = $1", [conversation.id, assistantIso]);
        await recordAudit(db, {
          userId,
          action: "advisor.run",
          targetType: "conversation",
          targetId: conversation.id,
          metadata: {
            provider: result.provider,
            model: result.model,
            mode: result.mode,
            toolCalls: result.toolCalls.map((call) => call.name),
            durationMs: result.durationMs
          }
        });

        const run: AdvisorRunView = {
          id: runId,
          provider: result.provider,
          model: result.model,
          mode: result.mode,
          status: "ok",
          toolCalls: result.toolCalls,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          totalTokens: result.usage.totalTokens,
          durationMs: result.durationMs,
          createdAt: assistantIso
        };
        return reply.send({
          message: { id: assistantId, role: "assistant", content: result.content, createdAt: assistantIso, run } satisfies AdvisorMessageView
        });
      } catch (error) {
        const message = failureMessage(error);
        const durationMs = Date.now() - startedAt;
        try {
          await db.query(
            `INSERT INTO advisor_runs (id, conversation_id, user_id, provider, model, mode, status, tool_calls, duration_ms, error, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'error', '[]'::jsonb, $7, $8, now())`,
            ["run_" + randomUUID(), conversation.id, userId, config.llm.provider, config.llm.model, config.llm.mode, durationMs, message]
          );
          await recordAudit(db, {
            userId,
            action: "advisor.error",
            targetType: "conversation",
            targetId: conversation.id,
            metadata: { provider: config.llm.provider, model: config.llm.model, mode: config.llm.mode }
          });
        } catch {
          // Audit/logging should not hide the original failure from the caller.
        }
        request.log.error({ err: error }, "Advisor run failed");
        return reply.code(502).send({ error: "advisor_failed", message });
      }
    }
  );

  app.post("/api/advisor/clear", { preHandler: auth }, async (request, reply) => {
    const authInfo = getAuth(request);
    await db.query("DELETE FROM advisor_conversations WHERE user_id = $1", [authInfo.user.id]);
    await recordAudit(db, { userId: authInfo.user.id, action: "advisor.cleared" });
    return reply.code(204).send();
  });
}
