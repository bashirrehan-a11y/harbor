export type NodeEnv = "development" | "test" | "production";
export type AuthMode = "dev" | "oidc";
export type LlmProviderKind = "offline" | "deepseek" | "openai-compatible";
export type PlaidEnvironment = "sandbox" | "production";

import { parseTokenEncryptionKey } from "./secrets.ts";

export interface AdvisorServiceConfig {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  host: string;
  port: number;
  token: string;
  databaseUrl: string;
  llm: AppConfig["llm"];
  logLevel: string;
}

export interface WorkerConfig {
  nodeEnv: NodeEnv;
  isProduction: boolean;
  appName: string;
  appUrl: string;
  databaseUrl: string;
  plaid: AppConfig["plaid"];
  snapTrade: AppConfig["snapTrade"];
  tokenEncryptionKey: Buffer | null;
  syncIntervalSeconds: number;
}

export interface AppConfig {
  appName: string;
  nodeEnv: NodeEnv;
  isProduction: boolean;
  host: string;
  port: number;
  appUrl: string;
  allowedOrigins: string[];
  authMode: AuthMode;
  allowedEmail: string | null;
  oidc: {
    issuer: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    scopes: string;
    providerName: string;
  } | null;
  sessionTtlDays: number;
  cookieName: string;
  cookieSecure: boolean;
  database: {
    url: string | null;
    pgliteDir: string;
    migrationsDir: string;
  };
  seedDemo: boolean;
  llm: {
    provider: LlmProviderKind;
    label: string;
    model: string;
    baseUrl: string | null;
    apiKey: string | null;
    mode: "offline" | "live";
    deepseekThinking: boolean | null;
  };
  advisorService: {
    url: string | null;
    token: string | null;
    databaseUrl: string | null;
    host: string;
    port: number;
  };
  plaid: {
    clientId: string;
    secret: string;
    environment: PlaidEnvironment;
    baseUrl: string;
  } | null;
  snapTrade: {
    clientId: string;
    consumerKey: string;
    baseUrl: string;
  } | null;
  tokenEncryptionKey: Buffer | null;
  syncIntervalSeconds: number;
  logLevel: string;
}

function bool(value: string | undefined, fallback = false): boolean {
  if (value === undefined || value.trim() === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

function trimmed(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const v = value.trim();
  return v === "" ? undefined : v;
}

function parseInteger(name: string, value: string | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(name + " must be an integer between " + min + " and " + max);
  }
  return n;
}

function parseUrl(name: string, value: string | undefined, fallback?: string, requiredHttps = false): string {
  const raw = value ?? fallback;
  if (!raw) throw new Error(name + " is required");
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(name + " must be a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(name + " must use http or https");
  }
  if (requiredHttps && url.protocol !== "https:") {
    throw new Error(name + " must use https in production");
  }
  return url.toString().replace(/\/$/, "");
}

function parseLlmConfig(
  env: Record<string, string | undefined>,
  isProduction: boolean,
  remoteAdvisor: boolean
): AppConfig["llm"] {
  const llmProviderRaw = trimmed(env.LLM_PROVIDER) ?? "offline";
  if (llmProviderRaw !== "offline" && llmProviderRaw !== "deepseek" && llmProviderRaw !== "openai-compatible") {
    throw new Error("LLM_PROVIDER must be offline, deepseek, or openai-compatible");
  }
  const llmProvider = llmProviderRaw as LlmProviderKind;
  let llm: AppConfig["llm"];
  if (llmProvider === "offline") {
    llm = {
      provider: "offline",
      label: "Local demo advisor",
      model: trimmed(env.LLM_MODEL) ?? "deterministic-demo",
      baseUrl: null,
      apiKey: null,
      mode: "offline",
      deepseekThinking: null
    };
  } else if (llmProvider === "deepseek") {
    const allowOfficial = bool(env.ALLOW_OFFICIAL_DEEPSEEK_API, false);
    if (!allowOfficial) {
      throw new Error(
        "LLM_PROVIDER=deepseek uses the official DeepSeek API. Set ALLOW_OFFICIAL_DEEPSEEK_API=true to confirm you accept its data terms, or use LLM_PROVIDER=openai-compatible for a zero-retention US host."
      );
    }
    if (isProduction) {
      throw new Error(
        "The official DeepSeek API is not permitted for live production deployments in this project. Use LLM_PROVIDER=openai-compatible with a US zero-retention host."
      );
    }
    const apiKey = trimmed(env.LLM_API_KEY);
    if (!apiKey && !remoteAdvisor) throw new Error("LLM_API_KEY is required for LLM_PROVIDER=deepseek");
    const baseUrl = parseUrl("LLM_BASE_URL", trimmed(env.LLM_BASE_URL), "https://api.deepseek.com");
    const thinkingRaw = trimmed(env.LLM_THINKING)?.toLowerCase() ?? "disabled";
    if (thinkingRaw !== "enabled" && thinkingRaw !== "disabled") {
      throw new Error("LLM_THINKING must be enabled or disabled");
    }
    llm = {
      provider: "deepseek",
      label: "DeepSeek (official API)",
      model: trimmed(env.LLM_MODEL) ?? "deepseek-flash",
      baseUrl,
      apiKey: apiKey ?? null,
      mode: "live",
      deepseekThinking: thinkingRaw === "enabled"
    };
  } else {
    const baseUrl = parseUrl("LLM_BASE_URL", trimmed(env.LLM_BASE_URL), undefined, isProduction);
    const model = trimmed(env.LLM_MODEL);
    if (!model) throw new Error("LLM_MODEL is required for LLM_PROVIDER=openai-compatible");
    const apiKey = trimmed(env.LLM_API_KEY);
    if (!apiKey && !remoteAdvisor) throw new Error("LLM_API_KEY is required for LLM_PROVIDER=openai-compatible");
    llm = {
      provider: "openai-compatible",
      label: trimmed(env.LLM_PROVIDER_LABEL) ?? "DeepSeek (zero-retention host)",
      model,
      baseUrl,
      apiKey: apiKey ?? null,
      mode: "live",
      deepseekThinking: null
    };
  }
  return llm;
}

function validateHttpUrlPreserving(name: string, raw: string, requiredHttps = false): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(name + " must be a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(name + " must use http or https");
  }
  if (requiredHttps && url.protocol !== "https:") {
    throw new Error(name + " must use https in production");
  }
  return raw;
}

function parseProviderSettings(
  env: Record<string, string | undefined>,
  isProduction: boolean
): Pick<AppConfig, "plaid" | "snapTrade" | "tokenEncryptionKey"> {
  const plaidClientId = trimmed(env.PLAID_CLIENT_ID);
  const plaidSecret = trimmed(env.PLAID_SECRET);
  let plaid: AppConfig["plaid"] = null;
  if (plaidClientId || plaidSecret) {
    if (!plaidClientId || !plaidSecret) {
      throw new Error("PLAID_CLIENT_ID and PLAID_SECRET must be set together");
    }
    const plaidEnvRaw = (trimmed(env.PLAID_ENV) ?? "sandbox").toLowerCase();
    if (plaidEnvRaw !== "sandbox" && plaidEnvRaw !== "production") {
      throw new Error("PLAID_ENV must be sandbox or production");
    }
    if (isProduction && plaidEnvRaw !== "production") {
      throw new Error("PLAID_ENV must be production when NODE_ENV=production");
    }
    const defaultPlaidBaseUrl = plaidEnvRaw === "production" ? "https://production.plaid.com" : "https://sandbox.plaid.com";
    plaid = {
      clientId: plaidClientId,
      secret: plaidSecret,
      environment: plaidEnvRaw,
      baseUrl: parseUrl("PLAID_BASE_URL", trimmed(env.PLAID_BASE_URL), defaultPlaidBaseUrl, isProduction)
    };
  }

  const snapTradeClientId = trimmed(env.SNAPTRADE_CLIENT_ID);
  const snapTradeConsumerKey = trimmed(env.SNAPTRADE_CONSUMER_KEY);
  let snapTrade: AppConfig["snapTrade"] = null;
  if (snapTradeClientId || snapTradeConsumerKey) {
    if (!snapTradeClientId || !snapTradeConsumerKey) {
      throw new Error("SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY must be set together");
    }
    snapTrade = {
      clientId: snapTradeClientId,
      consumerKey: snapTradeConsumerKey,
      baseUrl: parseUrl("SNAPTRADE_BASE_URL", trimmed(env.SNAPTRADE_BASE_URL), "https://api.snaptrade.com", isProduction)
    };
  }

  const tokenKeyRaw = trimmed(env.TOKEN_ENCRYPTION_KEY);
  const tokenEncryptionKey = tokenKeyRaw ? parseTokenEncryptionKey(tokenKeyRaw) : null;
  if (isProduction && !tokenEncryptionKey) {
    throw new Error("TOKEN_ENCRYPTION_KEY is required in production");
  }
  if (plaid && !tokenEncryptionKey) {
    throw new Error("TOKEN_ENCRYPTION_KEY is required when Plaid is configured");
  }
  return { plaid, snapTrade, tokenEncryptionKey };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const nodeEnvRaw = trimmed(env.NODE_ENV) ?? "development";
  if (nodeEnvRaw !== "development" && nodeEnvRaw !== "test" && nodeEnvRaw !== "production") {
    throw new Error("NODE_ENV must be development, test, or production");
  }
  const nodeEnv = nodeEnvRaw as NodeEnv;
  const isProduction = nodeEnv === "production";

  const port = parseInteger("API_PORT", env.API_PORT, 8787, 1, 65535);
  const host = trimmed(env.API_HOST) ?? "127.0.0.1";
  const appUrl = parseUrl("APP_URL", env.APP_URL, isProduction ? undefined : "http://localhost:5173", isProduction);
  const allowedOrigins = new Set<string>([appUrl]);
  if (!isProduction) {
    allowedOrigins.add("http://localhost:" + port);
    allowedOrigins.add("http://127.0.0.1:" + port);
    allowedOrigins.add("http://localhost:5173");
    allowedOrigins.add("http://127.0.0.1:5173");
  }

  const authModeRaw = trimmed(env.AUTH_MODE) ?? (isProduction ? "oidc" : "dev");
  if (authModeRaw !== "dev" && authModeRaw !== "oidc") {
    throw new Error("AUTH_MODE must be dev or oidc");
  }
  if (isProduction && authModeRaw === "dev") {
    throw new Error("AUTH_MODE=dev is not allowed in production");
  }
  const authMode = authModeRaw as AuthMode;
  const allowedEmail = trimmed(env.ALLOWED_EMAIL)?.toLowerCase() ?? null;
  if (authMode === "oidc" && !allowedEmail) {
    throw new Error("ALLOWED_EMAIL is required when AUTH_MODE=oidc");
  }

  let oidc: AppConfig["oidc"] = null;
  if (authMode === "oidc") {
    const issuerRaw = trimmed(env.OIDC_ISSUER);
    const clientId = trimmed(env.OIDC_CLIENT_ID);
    const clientSecret = trimmed(env.OIDC_CLIENT_SECRET);
    if (!issuerRaw || !clientId || !clientSecret) {
      throw new Error("OIDC_ISSUER, OIDC_CLIENT_ID, and OIDC_CLIENT_SECRET are required for AUTH_MODE=oidc");
    }
    // OIDC compares the issuer string exactly, so validate the URL without
    // normalizing away a meaningful trailing slash.
    const issuer = validateHttpUrlPreserving("OIDC_ISSUER", issuerRaw, isProduction);
    const redirectUri = validateHttpUrlPreserving(
      "OIDC_REDIRECT_URI",
      trimmed(env.OIDC_REDIRECT_URI) ?? appUrl + "/api/auth/callback",
      isProduction
    );
    oidc = {
      issuer,
      clientId,
      clientSecret,
      redirectUri,
      scopes: trimmed(env.OIDC_SCOPES) ?? "openid email profile",
      providerName: trimmed(env.OIDC_PROVIDER_NAME) ?? "Pocket ID"
    };
  }

  const cookieSecure = appUrl.startsWith("https://");
  const cookieName = cookieSecure ? "__Host-harbor_session" : "harbor_session";

  const databaseUrl = trimmed(env.DATABASE_URL) ?? null;
  const pgliteDir = trimmed(env.PGLITE_DIR) ?? ".data/pglite";
  const migrationsDir = trimmed(env.MIGRATIONS_DIR) ?? "migrations";

  const llm = parseLlmConfig(env, isProduction, Boolean(trimmed(env.ADVISOR_SERVICE_URL)));

  const advisorServiceUrlRaw = trimmed(env.ADVISOR_SERVICE_URL) ?? null;
  const advisorServiceUrl = advisorServiceUrlRaw
    ? parseUrl("ADVISOR_SERVICE_URL", advisorServiceUrlRaw)
    : null;
  const advisorInternalToken = trimmed(env.ADVISOR_INTERNAL_TOKEN) ?? null;
  const advisorDatabaseUrl = trimmed(env.ADVISOR_DATABASE_URL) ?? null;
  const advisorHost = trimmed(env.ADVISOR_HOST) ?? "127.0.0.1";
  const advisorPort = parseInteger("ADVISOR_PORT", env.ADVISOR_PORT, 8788, 1, 65535);
  if (advisorServiceUrl && !advisorInternalToken) {
    throw new Error("ADVISOR_INTERNAL_TOKEN is required when ADVISOR_SERVICE_URL is set");
  }
  if (advisorInternalToken && advisorInternalToken.length < 24) {
    throw new Error("ADVISOR_INTERNAL_TOKEN must be at least 24 characters");
  }
  if (advisorServiceUrl && !advisorDatabaseUrl) {
    throw new Error("ADVISOR_DATABASE_URL is required when ADVISOR_SERVICE_URL is set");
  }

  const { plaid, snapTrade, tokenEncryptionKey } = parseProviderSettings(env, isProduction);
  if (isProduction && !advisorServiceUrl) {
    throw new Error("ADVISOR_SERVICE_URL is required in production so the advisor runs in a separate, read-only process");
  }
  if (isProduction && !advisorDatabaseUrl) {
    throw new Error("ADVISOR_DATABASE_URL is required in production");
  }

  return {
    appName: "Harbor",
    nodeEnv,
    isProduction,
    host,
    port,
    appUrl,
    allowedOrigins: [...allowedOrigins],
    authMode,
    allowedEmail,
    oidc,
    sessionTtlDays: parseInteger("SESSION_TTL_DAYS", env.SESSION_TTL_DAYS, 7, 1, 90),
    cookieName,
    cookieSecure,
    database: { url: databaseUrl, pgliteDir, migrationsDir },
    seedDemo: bool(env.SEED_DEMO, false),
    llm,
    advisorService: {
      url: advisorServiceUrl,
      token: advisorInternalToken,
      databaseUrl: advisorDatabaseUrl,
      host: advisorHost,
      port: advisorPort
    },
    plaid,
    snapTrade,
    tokenEncryptionKey,
    syncIntervalSeconds: parseInteger("SYNC_INTERVAL_SECONDS", env.SYNC_INTERVAL_SECONDS, 900, 30, 86400),
    logLevel: trimmed(env.LOG_LEVEL) ?? (isProduction ? "info" : "info")
  };
}

export function loadAdvisorServiceConfig(env: Record<string, string | undefined> = process.env): AdvisorServiceConfig {
  const nodeEnvRaw = trimmed(env.NODE_ENV) ?? "development";
  if (nodeEnvRaw !== "development" && nodeEnvRaw !== "test" && nodeEnvRaw !== "production") {
    throw new Error("NODE_ENV must be development, test, or production");
  }
  const nodeEnv = nodeEnvRaw as NodeEnv;
  const isProduction = nodeEnv === "production";

  const token = trimmed(env.ADVISOR_INTERNAL_TOKEN);
  if (!token) throw new Error("ADVISOR_INTERNAL_TOKEN is required to run the advisor service");
  if (token.length < 24) throw new Error("ADVISOR_INTERNAL_TOKEN must be at least 24 characters");
  const databaseUrl = trimmed(env.ADVISOR_DATABASE_URL);
  if (!databaseUrl) {
    throw new Error("ADVISOR_DATABASE_URL is required to run the advisor service. Use the read-only harbor_advisor role.");
  }

  return {
    nodeEnv,
    isProduction,
    host: trimmed(env.ADVISOR_HOST) ?? "127.0.0.1",
    port: parseInteger("ADVISOR_PORT", env.ADVISOR_PORT, 8788, 1, 65535),
    token,
    databaseUrl,
    llm: parseLlmConfig(env, isProduction, false),
    logLevel: trimmed(env.LOG_LEVEL) ?? "info"
  };
}

export function loadWorkerConfig(env: Record<string, string | undefined> = process.env): WorkerConfig {
  const nodeEnvRaw = trimmed(env.NODE_ENV) ?? "development";
  if (nodeEnvRaw !== "development" && nodeEnvRaw !== "test" && nodeEnvRaw !== "production") {
    throw new Error("NODE_ENV must be development, test, or production");
  }
  const nodeEnv = nodeEnvRaw as NodeEnv;
  const isProduction = nodeEnv === "production";
  const databaseUrl = trimmed(env.DATABASE_URL);
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for the sync worker. Local PGlite is single-process; use the manual Sync controls.");
  }
  const appUrl = parseUrl("APP_URL", env.APP_URL, isProduction ? undefined : "http://localhost:5173", isProduction);
  const { plaid, snapTrade, tokenEncryptionKey } = parseProviderSettings(env, isProduction);
  return {
    nodeEnv,
    isProduction,
    appName: "Harbor",
    appUrl,
    databaseUrl,
    plaid,
    snapTrade,
    tokenEncryptionKey,
    syncIntervalSeconds: parseInteger("SYNC_INTERVAL_SECONDS", env.SYNC_INTERVAL_SECONDS, 900, 30, 86400)
  };
}

