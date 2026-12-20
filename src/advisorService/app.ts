import { timingSafeEqual } from "node:crypto";
import Fastify from "fastify";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import { z } from "zod";
import type { QueryExecutor } from "../server/db.ts";
import type { AppConfig } from "../server/config.ts";
import { runAdvisor } from "../advisor/agent.ts";
import { LlmError } from "../advisor/llm.ts";

export interface AdvisorServiceOptions {
  db: QueryExecutor;
  llm: AppConfig["llm"];
  token: string;
  logger?: FastifyServerOptions["logger"];
  bodyLimit?: number;
}

const historyMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(50_000)
});

const runBodySchema = z.object({
  history: z.array(historyMessageSchema).min(1).max(12)
});

function tokenMatches(value: string | undefined, expected: string): boolean {
  if (!value || !value.startsWith("Bearer ")) return false;
  const provided = Buffer.from(value.slice(7), "utf8");
  const wanted = Buffer.from(expected, "utf8");
  return provided.length === wanted.length && timingSafeEqual(provided, wanted);
}

/**
 * Internal HTTP surface for the standalone advisor process. It has no UI,
 * cookies, OIDC, or CORS; the API authenticates with a shared bearer token.
 * The process's database URL must use a SELECT-only role.
 */
export function buildAdvisorService(options: AdvisorServiceOptions): FastifyInstance {
  if (options.token.length < 24) {
    throw new Error("ADVISOR_INTERNAL_TOKEN must be at least 24 characters");
  }
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: options.bodyLimit ?? 750_000
  });

  app.get("/health", async (_request, reply) => {
    try {
      await options.db.query("SELECT 1");
      return { status: "ok", service: "harbor-advisor" };
    } catch (error) {
      app.log.error(
        { code: error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined },
        "Advisor health check database probe failed"
      );
      return reply.code(503).send({ status: "unavailable", service: "harbor-advisor" });
    }
  });

  app.post("/run", async (request, reply) => {
    if (!tokenMatches(request.headers.authorization, options.token)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const parsed = runBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    try {
      return await runAdvisor(options.db, options.llm, parsed.data.history);
    } catch (error) {
      if (error instanceof LlmError && error.status === 429) {
        return reply.code(429).send({ error: "llm_rate_limited" });
      }
      app.log.error({ err: error }, "Advisor service run failed");
      return reply.code(502).send({ error: "advisor_failed" });
    }
  });

  return app;
}
