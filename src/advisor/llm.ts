import type { ToolDefinition } from "./tools.ts";

export interface LlmToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface LlmCompletion {
  content: string | null;
  toolCalls: LlmToolCall[];
  usage: LlmUsage | null;
}

export interface LlmProvider {
  readonly provider: string;
  readonly model: string;
  readonly mode: "live" | "offline";
  complete(messages: LlmMessage[], tools: ToolDefinition[]): Promise<LlmCompletion>;
}

export class LlmError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = "LlmError";
    this.status = status;
  }
}

export interface OpenAiCompatibleOptions {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  thinking: boolean | null;
}

function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "");
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeToolCalls(raw: unknown): LlmToolCall[] {
  if (!Array.isArray(raw)) return [];
  const calls: LlmToolCall[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const call = item as Record<string, unknown>;
    const fn = call.function as Record<string, unknown> | undefined;
    if (!fn || typeof fn.name !== "string") continue;
    const id = typeof call.id === "string" ? call.id : "call_" + calls.length;
    calls.push({
      id,
      type: "function",
      function: {
        name: fn.name,
        arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {})
      }
    });
  }
  return calls;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly provider: string;
  readonly model: string;
  readonly mode: "live" = "live";
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly thinking: boolean | null;

  constructor(options: OpenAiCompatibleOptions) {
    this.provider = options.provider;
    this.model = options.model;
    this.baseUrl = normalizeBaseUrl(options.baseUrl);
    this.apiKey = options.apiKey;
    this.thinking = options.thinking;
  }

  async complete(messages: LlmMessage[], tools: ToolDefinition[]): Promise<LlmCompletion> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      tools,
      tool_choice: "auto",
      stream: false
    };
    if (this.thinking !== null) {
      body.thinking = { type: this.thinking ? "enabled" : "disabled" };
    }

    let lastError: LlmError | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(this.baseUrl + "/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + this.apiKey
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90_000)
        });
        if (!response.ok) {
          const retryable = response.status === 429 || response.status >= 500;
          lastError = new LlmError("Advisor provider returned HTTP " + response.status, response.status);
          if (retryable && attempt === 0) {
            await new Promise((resolve) => setTimeout(resolve, 600));
            continue;
          }
          throw lastError;
        }
        const payload = (await response.json()) as Record<string, unknown>;
        const choices = payload.choices;
        if (!Array.isArray(choices) || choices.length === 0) {
          throw new LlmError("Advisor provider returned no choices", null);
        }
        const first = choices[0] as Record<string, unknown>;
        const message = first.message as Record<string, unknown> | undefined;
        if (!message) throw new LlmError("Advisor provider returned no message", null);
        const content = typeof message.content === "string" ? message.content : null;
        const toolCalls = normalizeToolCalls(message.tool_calls);
        const usageRaw = payload.usage as Record<string, unknown> | undefined;
        const usage: LlmUsage | null = usageRaw
          ? {
              inputTokens: numberOrNull(usageRaw.prompt_tokens),
              outputTokens: numberOrNull(usageRaw.completion_tokens),
              totalTokens: numberOrNull(usageRaw.total_tokens)
            }
          : null;
        return { content, toolCalls, usage };
      } catch (error) {
        if (error instanceof LlmError) {
          lastError = error;
          if (error.status === 429 || (error.status !== null && error.status >= 500)) {
            if (attempt === 0) {
              await new Promise((resolve) => setTimeout(resolve, 600));
              continue;
            }
          }
          throw error;
        }
        lastError = new LlmError("Advisor provider request failed", null);
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 600));
          continue;
        }
        throw lastError;
      }
    }
    throw lastError ?? new LlmError("Advisor provider request failed", null);
  }
}
