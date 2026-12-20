import { z } from "zod";
import type { QueryExecutor } from "../server/db.ts";
import type { AppConfig } from "../server/config.ts";
import { LlmError } from "./llm.ts";
import { runAdvisor, type AdvisorHistoryMessage, type AdvisorRunResult } from "./agent.ts";

export interface AdvisorRunner {
  run(history: AdvisorHistoryMessage[]): Promise<AdvisorRunResult>;
}

// The advisor service is internal, but validate its response shape so a
// misconfigured or compromised service cannot inject arbitrary data into the
// API's persistence layer.
const toolCallSchema = z.object({
  name: z.string(),
  argumentsSummary: z.string(),
  ok: z.boolean(),
  durationMs: z.number()
});

const usageSchema = z.object({
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  totalTokens: z.number().nullable()
});

const resultSchema = z.object({
  content: z.string(),
  provider: z.string(),
  model: z.string(),
  mode: z.enum(["live", "offline"]),
  toolCalls: z.array(toolCallSchema),
  usage: usageSchema,
  durationMs: z.number()
});

export function createAdvisorRunner(db: QueryExecutor, config: AppConfig): AdvisorRunner {
  const service = config.advisorService;
  if (!service.url) {
    return { run: (history) => runAdvisor(db, config.llm, history) };
  }
  if (!service.token) {
    throw new Error("ADVISOR_INTERNAL_TOKEN is required when ADVISOR_SERVICE_URL is set");
  }
  const endpoint = new URL("/run", service.url).toString();

  return {
    async run(history: AdvisorHistoryMessage[]): Promise<AdvisorRunResult> {
      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + service.token
          },
          body: JSON.stringify({ history }),
          signal: AbortSignal.timeout(300_000)
        });
      } catch {
        throw new LlmError("The advisor service could not be reached", null);
      }

      if (!response.ok) {
        if (response.status === 429) {
          throw new LlmError("The advisor service is rate-limited", 429);
        }
        throw new LlmError("The advisor service returned HTTP " + response.status, null);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new LlmError("The advisor service returned an unreadable response", null);
      }
      const parsed = resultSchema.safeParse(payload);
      if (!parsed.success) {
        throw new LlmError("The advisor service returned an invalid response", null);
      }
      return parsed.data;
    }
  };
}
