import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAdvisorServiceConfig, loadConfig, loadWorkerConfig } from "../src/server/config.ts";

const base = {
  NODE_ENV: "development",
  APP_URL: "http://localhost:5173",
  API_PORT: "8787",
  AUTH_MODE: "dev",
  LLM_PROVIDER: "offline"
};

test("development config defaults to offline advisor and local PGlite", () => {
  const config = loadConfig(base);
  assert.equal(config.authMode, "dev");
  assert.equal(config.llm.provider, "offline");
  assert.equal(config.llm.mode, "offline");
  assert.equal(config.cookieSecure, false);
  assert.equal(config.cookieName, "harbor_session");
  assert.ok(config.allowedOrigins.includes("http://localhost:5173"));
  assert.equal(config.appName, "Harbor");
});

test("dev login is refused in production", () => {
  assert.throws(
    () => loadConfig({
      ...base,
      NODE_ENV: "production",
      APP_URL: "https://finance.home.arpa",
      AUTH_MODE: "dev"
    }),
    /AUTH_MODE=dev is not allowed in production/
  );
});

test("official DeepSeek API is refused for production deployments", () => {
  const prod = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret",
    LLM_PROVIDER: "deepseek",
    LLM_API_KEY: "sk-test",
    ALLOW_OFFICIAL_DEEPSEEK_API: "true"
  };
  assert.throws(() => loadConfig(prod), /official DeepSeek API is not permitted/);
});

test("US-hosted OpenAI-compatible provider is the production live path", () => {
  const config = loadConfig({
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret",
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "https://api.together.xyz/v1",
    LLM_MODEL: "deepseek-test-model",
    LLM_API_KEY: "host-key",
    LLM_PROVIDER_LABEL: "DeepSeek (US zero-retention host)",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    ADVISOR_SERVICE_URL: "http://advisor:8788",
    ADVISOR_INTERNAL_TOKEN: "0123456789abcdef0123456789abcdef",
    ADVISOR_DATABASE_URL: "postgres://harbor_advisor:advisorpass@db:5432/harbor"
  });
  assert.equal(config.authMode, "oidc");
  assert.equal(config.llm.mode, "live");
  assert.equal(config.llm.provider, "openai-compatible");
  assert.equal(config.cookieSecure, true);
  assert.equal(config.cookieName, "__Host-harbor_session");
  assert.equal(config.oidc?.providerName, "Pocket ID");
  assert.equal(config.llm.deepseekThinking, null);
  assert.equal(config.llm.baseUrl, "https://api.together.xyz/v1");
  assert.equal(config.advisorService.url, "http://advisor:8788");
  assert.equal(config.advisorService.databaseUrl, "postgres://harbor_advisor:advisorpass@db:5432/harbor");
  assert.equal(config.advisorService.port, 8788);
  assert.equal(config.advisorService.host, "127.0.0.1");
});

test("remote advisor mode lets the API omit the LLM API key", () => {
  const env = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret",
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "https://us-host.example/v1",
    LLM_MODEL: "deepseek-test-model",
    LLM_PROVIDER_LABEL: "DeepSeek (US zero-retention host)",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString("base64"),
    ADVISOR_SERVICE_URL: "http://advisor:8788",
    ADVISOR_INTERNAL_TOKEN: "0123456789abcdef0123456789abcdef",
    ADVISOR_DATABASE_URL: "postgres://harbor_advisor:advisorpass@db:5432/harbor"
  };
  const config = loadConfig(env);
  assert.equal(config.llm.provider, "openai-compatible");
  assert.equal(config.llm.mode, "live");
  assert.equal(config.llm.apiKey, null);
  assert.throws(
    () => loadConfig({ ...env, ADVISOR_SERVICE_URL: undefined }),
    /LLM_API_KEY is required for LLM_PROVIDER=openai-compatible/
  );
});

test("production requires a separate, read-only advisor service", () => {
  const prod = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret",
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "https://api.together.xyz/v1",
    LLM_MODEL: "deepseek-test-model",
    LLM_API_KEY: "host-key",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64")
  };
  assert.throws(() => loadConfig(prod), /ADVISOR_SERVICE_URL is required in production/);
  assert.throws(
    () => loadConfig({ ...prod, ADVISOR_SERVICE_URL: "http://advisor:8788" }),
    /ADVISOR_INTERNAL_TOKEN is required when ADVISOR_SERVICE_URL is set/
  );
  assert.throws(
    () => loadConfig({ ...prod, ADVISOR_SERVICE_URL: "http://advisor:8788", ADVISOR_INTERNAL_TOKEN: "too-short" }),
    /ADVISOR_INTERNAL_TOKEN must be at least 24 characters/
  );
  assert.throws(
    () =>
      loadConfig({
        ...prod,
        ADVISOR_SERVICE_URL: "http://advisor:8788",
        ADVISOR_INTERNAL_TOKEN: "0123456789abcdef0123456789abcdef"
      }),
    /ADVISOR_DATABASE_URL is required when ADVISOR_SERVICE_URL is set/
  );
  const config = loadConfig({
    ...prod,
    ADVISOR_SERVICE_URL: "http://advisor:8788",
    ADVISOR_INTERNAL_TOKEN: "0123456789abcdef0123456789abcdef",
    ADVISOR_DATABASE_URL: "postgres://harbor_advisor:advisorpass@db:5432/harbor",
    ADVISOR_HOST: "0.0.0.0",
    ADVISOR_PORT: "8788"
  });
  assert.equal(config.advisorService.host, "0.0.0.0");
  assert.equal(config.advisorService.port, 8788);
});

test("OIDC endpoints must use HTTPS in production", () => {
  const prod = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret"
  };
  assert.throws(
    () => loadConfig({ ...prod, OIDC_ISSUER: "http://id.example.com" }),
    /OIDC_ISSUER must use https in production/
  );
  assert.throws(
    () => loadConfig({
      ...prod,
      OIDC_ISSUER: "https://id.example.com",
      OIDC_REDIRECT_URI: "http://finance.home.arpa/api/auth/callback"
    }),
    /OIDC_REDIRECT_URI must use https in production/
  );
});

test("official DeepSeek in development requires an explicit opt-in", () => {
  const env = { ...base, LLM_PROVIDER: "deepseek", LLM_API_KEY: "sk-test" };
  assert.throws(() => loadConfig(env), /ALLOW_OFFICIAL_DEEPSEEK_API=true/);
  const config = loadConfig({ ...env, ALLOW_OFFICIAL_DEEPSEEK_API: "true" });
  assert.equal(config.llm.mode, "live");
  assert.equal(config.llm.model, "deepseek-flash");
  assert.equal(config.llm.deepseekThinking, false);
});

test("Plaid configuration requires OAuth credentials and an encryption key", () => {
  const plaidEnv = {
    ...base,
    PLAID_CLIENT_ID: "client-id",
    PLAID_SECRET: "secret",
    PLAID_ENV: "production"
  };
  assert.throws(() => loadConfig(plaidEnv), /TOKEN_ENCRYPTION_KEY is required when Plaid is configured/);
  const config = loadConfig({ ...plaidEnv, TOKEN_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=" });
  assert.equal(config.plaid?.environment, "production");
  assert.equal(config.plaid?.baseUrl, "https://production.plaid.com");
  assert.equal(config.tokenEncryptionKey?.length, 32);

  const sandboxConfig = loadConfig({
    ...plaidEnv,
    PLAID_ENV: "sandbox",
    TOKEN_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc="
  });
  assert.equal(sandboxConfig.plaid?.baseUrl, "https://sandbox.plaid.com");

  assert.throws(
    () => loadConfig({ ...plaidEnv, PLAID_CLIENT_ID: undefined, TOKEN_ENCRYPTION_KEY: "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=" }),
    /PLAID_CLIENT_ID and PLAID_SECRET must be set together/
  );
  assert.throws(
    () => loadConfig({ ...plaidEnv, TOKEN_ENCRYPTION_KEY: "not-a-32-byte-key" }),
    /TOKEN_ENCRYPTION_KEY/
  );
});

test("SnapTrade configuration requires both personal-key fields", () => {
  assert.throws(
    () => loadConfig({ ...base, SNAPTRADE_CLIENT_ID: "client-id" }),
    /SNAPTRADE_CLIENT_ID and SNAPTRADE_CONSUMER_KEY must be set together/
  );
  const config = loadConfig({
    ...base,
    SNAPTRADE_CLIENT_ID: "client-id",
    SNAPTRADE_CONSUMER_KEY: "consumer-key"
  });
  assert.equal(config.snapTrade?.clientId, "client-id");
  assert.equal(config.snapTrade?.baseUrl, "https://api.snaptrade.com");
});

test("advisor service config needs only its LLM and advisor settings", () => {
  const env = {
    NODE_ENV: "production",
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "https://us-host.example/v1",
    LLM_MODEL: "deepseek-test-model",
    LLM_API_KEY: "host-key",
    LLM_PROVIDER_LABEL: "DeepSeek (US zero-retention host)",
    ADVISOR_INTERNAL_TOKEN: "0123456789abcdef0123456789abcdef",
    ADVISOR_DATABASE_URL: "postgres://harbor_advisor:advisorpass@db:5432/harbor",
    ADVISOR_HOST: "0.0.0.0",
    ADVISOR_PORT: "8788"
  };
  const config = loadAdvisorServiceConfig(env);
  assert.equal(config.nodeEnv, "production");
  assert.equal(config.llm.mode, "live");
  assert.equal(config.llm.provider, "openai-compatible");
  assert.equal(config.llm.apiKey, "host-key");
  assert.equal(config.databaseUrl, env.ADVISOR_DATABASE_URL);
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 8788);

  assert.throws(
    () => loadAdvisorServiceConfig({ ...env, ADVISOR_INTERNAL_TOKEN: undefined }),
    /ADVISOR_INTERNAL_TOKEN is required to run the advisor service/
  );
  assert.throws(
    () => loadAdvisorServiceConfig({ ...env, ADVISOR_DATABASE_URL: undefined }),
    /ADVISOR_DATABASE_URL is required to run the advisor service/
  );
  assert.throws(
    () => loadAdvisorServiceConfig({ ...env, LLM_PROVIDER: "deepseek", ALLOW_OFFICIAL_DEEPSEEK_API: "true" }),
    /official DeepSeek API is not permitted/
  );
});

test("worker config needs only database and sync settings", () => {
  const env = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    DATABASE_URL: "postgres://harbor:app-password@db:5432/harbor",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 10).toString("base64"),
    PLAID_CLIENT_ID: "plaid-client",
    PLAID_SECRET: "plaid-secret",
    PLAID_ENV: "production",
    PLAID_BASE_URL: "",
    SNAPTRADE_CLIENT_ID: "snaptrade-client",
    SNAPTRADE_CONSUMER_KEY: "snaptrade-key",
    SNAPTRADE_BASE_URL: "",
    SYNC_INTERVAL_SECONDS: "600"
  };
  const config = loadWorkerConfig(env);
  assert.equal(config.databaseUrl, env.DATABASE_URL);
  assert.equal(config.appUrl, "https://finance.home.arpa");
  assert.equal(config.plaid?.baseUrl, "https://production.plaid.com");
  assert.equal(config.snapTrade?.baseUrl, "https://api.snaptrade.com");
  assert.equal(config.tokenEncryptionKey?.length, 32);
  assert.equal(config.syncIntervalSeconds, 600);

  assert.throws(
    () => loadWorkerConfig({ ...env, DATABASE_URL: undefined }),
    /DATABASE_URL is required for the sync worker/
  );
  assert.throws(
    () => loadWorkerConfig({ ...env, PLAID_SECRET: "" }),
    /PLAID_CLIENT_ID and PLAID_SECRET must be set together/
  );
});

test("production requires an encryption key even without Plaid", () => {
  const prod = {
    NODE_ENV: "production",
    APP_URL: "https://finance.home.arpa",
    AUTH_MODE: "oidc",
    ALLOWED_EMAIL: "owner@example.com",
    OIDC_ISSUER: "https://id.example.com",
    OIDC_CLIENT_ID: "harbor",
    OIDC_CLIENT_SECRET: "secret",
    LLM_PROVIDER: "openai-compatible",
    LLM_BASE_URL: "https://api.together.xyz/v1",
    LLM_MODEL: "deepseek-test-model",
    LLM_API_KEY: "host-key"
  };
  assert.throws(() => loadConfig(prod), /TOKEN_ENCRYPTION_KEY is required in production/);
});

test("OIDC mode requires an allowed email and issuer details", () => {
  assert.throws(() => loadConfig({ ...base, AUTH_MODE: "oidc" }), /ALLOWED_EMAIL/);
  assert.throws(
    () => loadConfig({ ...base, AUTH_MODE: "oidc", ALLOWED_EMAIL: "owner@example.com" }),
    /OIDC_ISSUER/
  );
});
