import type { AppConfig } from "../server/config.ts";
import type { LlmProvider } from "./llm.ts";
import { OpenAiCompatibleProvider } from "./llm.ts";
import { OfflineDemoProvider } from "./offlineProvider.ts";

export function createLlmProvider(llm: AppConfig["llm"]): LlmProvider {
  if (llm.provider === "offline") {
    return new OfflineDemoProvider(llm.model);
  }
  if (!llm.baseUrl || !llm.apiKey) {
    throw new Error("LLM provider is missing base URL or API key");
  }
  return new OpenAiCompatibleProvider({
    provider: llm.provider,
    model: llm.model,
    baseUrl: llm.baseUrl,
    apiKey: llm.apiKey,
    thinking: llm.deepseekThinking
  });
}
