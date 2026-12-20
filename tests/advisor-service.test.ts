import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/server/config.ts";
import { buildApp } from "../src/server/app.ts";
import { openTestDb } from "./helpers.ts";
import { buildAdvisorService } from "../src/advisorService/app.ts";
import type { AdvisorRunResult } from "../src/advisor/agent.ts";
import type { QueryExecutor } from "../src/server/db.ts";

const TOKEN = "0123456789abcdef0123456789abcdef";

function offlineLlm() {
  return loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "dev",
    LLM_PROVIDER: "offline"
  }).llm;
}

function bodyOf<T>(response: { payload: string }): T {
  return JSON.parse(response.payload) as T;
}

test("advisor service requires its bearer token and runs read-only tools", async () => {
  const db = await openTestDb();
  const app = buildAdvisorService({ db, llm: offlineLlm(), token: TOKEN, logger: false });
  try {
    const history = [{ role: "user", content: "Where did my money go last month?" }];
    const unauthorized = await app.inject({ method: "POST", url: "/run", payload: { history } });
    assert.equal(unauthorized.statusCode, 401);
    const badToken = await app.inject({ method: "POST", url: "/run", headers: { authorization: "Bearer wrong-token" }, payload: { history } });
    assert.equal(badToken.statusCode, 401);
    const invalid = await app.inject({ method: "POST", url: "/run", headers: { authorization: "Bearer " + TOKEN }, payload: { history: [] } });
    assert.equal(invalid.statusCode, 400);

    const result = await app.inject({
      method: "POST",
      url: "/run",
      headers: { authorization: "Bearer " + TOKEN },
      payload: { history }
    });
    assert.equal(result.statusCode, 200);
    const body = bodyOf<AdvisorRunResult>(result);
    assert.equal(body.mode, "offline");
    assert.equal(body.provider, "offline");
    assert.match(body.content, /Local demo summary/);
    assert.equal(body.toolCalls[0]?.name, "get_spending_by_category");
    assert.ok(body.content.includes("Net spending"));

    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 200);
  } finally {
    await app.close();
    await db.close();
  }
});

test("advisor service reports unavailable when its database probe fails", async () => {
  const failingDb = {
    query: async () => {
      throw new Error("postgres://db-user:secret-password@db/harbor is unreachable");
    },
    exec: async () => undefined
  } as unknown as QueryExecutor;
  const app = buildAdvisorService({ db: failingDb, llm: offlineLlm(), token: TOKEN, logger: false });
  try {
    const health = await app.inject({ method: "GET", url: "/health" });
    assert.equal(health.statusCode, 503);
    const body = bodyOf<{ status: string; service: string }>(health);
    assert.equal(body.status, "unavailable");
    assert.equal(body.service, "harbor-advisor");
    assert.ok(!health.payload.includes("secret-password"));
  } finally {
    await app.close();
  }
});

test("API routes use the separate advisor service when configured", async () => {
  const advisorDb = await openTestDb();
  const apiDb = await openTestDb();
  // Give the advisor server a distinct model name so the assertion below proves
  // the API used the remote process rather than its own in-process fallback.
  const advisorApp = buildAdvisorService({
    db: advisorDb,
    llm: { ...offlineLlm(), model: "remote-service-model" },
    token: TOKEN,
    logger: false
  });
  await advisorApp.listen({ host: "127.0.0.1", port: 0 });
  const address = advisorApp.addresses()[0];
  if (!address || typeof address === "string") throw new Error("expected an advisor service TCP address");
  const config = loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "dev",
    LLM_PROVIDER: "offline",
    ADVISOR_SERVICE_URL: "http://127.0.0.1:" + address.port,
    ADVISOR_INTERNAL_TOKEN: TOKEN,
    ADVISOR_DATABASE_URL: "postgres://harbor_advisor:unused@127.0.0.1:5432/harbor"
  });
  const apiApp = await buildApp({ db: apiDb, config, staticDir: null });
  try {
    const health = await apiApp.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 200);
    assert.equal(bodyOf<{ advisorMode: string }>(health).advisorMode, "remote");

    const csrf = { "x-requested-with": "harbor", origin: "http://localhost:5173" };
    const login = await apiApp.inject({
      method: "POST",
      url: "/api/auth/dev-login",
      headers: { ...csrf, "content-type": "application/json" },
      payload: "{}"
    });
    assert.equal(login.statusCode, 200);
    const cookie = (Array.isArray(login.headers["set-cookie"]) ? login.headers["set-cookie"][0] : login.headers["set-cookie"])?.split(";")[0] ?? "";
    assert.match(cookie, /^harbor_session=/);

    const answer = await apiApp.inject({
      method: "POST",
      url: "/api/advisor/messages",
      headers: { ...csrf, "content-type": "application/json", cookie },
      payload: { content: "Where did my money go last month?" }
    });
    assert.equal(answer.statusCode, 200, answer.payload);
    const body = bodyOf<{ message: { content: string; run: { mode: string; model: string; toolCalls: { name: string }[] } } }>(answer);
    assert.match(body.message.content, /Local demo summary/);
    assert.equal(body.message.run.mode, "offline");
    assert.equal(body.message.run.toolCalls[0]?.name, "get_spending_by_category");
    assert.equal(body.message.run.model, "remote-service-model");

    const stored = await apiDb.query<{ count: number; model: string }>("SELECT COUNT(*)::int AS count, MIN(model) AS model FROM advisor_runs");
    assert.equal(stored[0]?.count, 1);
    assert.equal(stored[0]?.model, "remote-service-model");
  } finally {
    await apiApp.close();
    await apiDb.close();
    await advisorApp.close();
    await advisorDb.close();
  }
});
