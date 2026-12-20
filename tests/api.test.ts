import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/server/config.ts";
import { buildApp } from "../src/server/app.ts";
import { openTestDb } from "./helpers.ts";

function bodyOf<T>(response: { payload: string }): T {
  return JSON.parse(response.payload) as T;
}

test("API health reports unavailable when its database probe fails", async () => {
  const config = loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "dev",
    LLM_PROVIDER: "offline"
  });
  const db = await openTestDb();
  const app = await buildApp({ db, config, staticDir: null });
  const originalQuery = db.query;
  db.query = (async () => {
    throw new Error("postgres://db-user:secret-password@db/harbor is unreachable");
  }) as typeof db.query;
  try {
    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 503);
    assert.equal(bodyOf<{ status: string }>(health).status, "unavailable");
    assert.ok(!health.payload.includes("secret-password"));
    assert.ok(!health.payload.includes("postgres://"));
  } finally {
    db.query = originalQuery;
    await app.close();
    await db.close();
  }
});

test("authenticated manual-import and advisor flow works end to end", async () => {
  const config = loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "dev",
    LLM_PROVIDER: "offline"
  });
  const db = await openTestDb();
  const app = await buildApp({ db, config, staticDir: null });
  try {
    const csrf = { "x-requested-with": "harbor", origin: "http://localhost:5173" };
    const jsonHeaders = { ...csrf, "content-type": "application/json" };

    const health = await app.inject({ method: "GET", url: "/api/health" });
    assert.equal(health.statusCode, 200);
    assert.equal(health.headers["x-content-type-options"], "nosniff");
    assert.ok(health.headers["content-security-policy"]);

    const unauthorized = await app.inject({ method: "GET", url: "/api/overview" });
    assert.equal(unauthorized.statusCode, 401);

    const csrfFailure = await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: "{}", headers: { "content-type": "application/json" } });
    assert.equal(csrfFailure.statusCode, 403);

    const login = await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: "{}", headers: jsonHeaders });
    assert.equal(login.statusCode, 200);
    const setCookie = login.headers["set-cookie"];
    const cookieHeader = Array.isArray(setCookie) ? setCookie[0] : setCookie;
    assert.ok(cookieHeader);
    const cookie = cookieHeader.split(";")[0];
    assert.match(cookie, /^harbor_session=/);
    const authHeaders = { ...csrf, cookie };

    const me = await app.inject({ method: "GET", url: "/api/auth/me", headers: authHeaders });
    assert.equal(me.statusCode, 200);
    assert.equal(bodyOf<{ user: { email: string } }>(me).user.email, "demo@harbor.local");

    const overview = await app.inject({ method: "GET", url: "/api/overview", headers: authHeaders });
    assert.equal(overview.statusCode, 200);
    const initial = bodyOf<{ dataMode: string; accounts: unknown[]; netWorth: { netWorth: number } }>(overview);
    assert.equal(initial.dataMode, "demo");
    assert.equal(initial.accounts.length, 7);
    assert.equal(initial.netWorth.netWorth, 183826.23);

    const createdResponse = await app.inject({
      method: "POST",
      url: "/api/accounts/manual",
      headers: { ...jsonHeaders, cookie },
      payload: { name: "Local checking", institutionName: "Truist", type: "depository", currentBalance: "1234.56", mask: "7788" }
    });
    assert.equal(createdResponse.statusCode, 201);
    const created = bodyOf<{ account: { id: string; currentBalance: number } }>(createdResponse);
    assert.equal(created.account.currentBalance, 1234.56);
    assert.ok(created.account.id);

    const csv = "date,description,amount,category\n2026-12-01,Coffee shop,-4.50,Dining\n12/02/2026,Paycheck,2500.00,Payroll\n";
    const importedResponse = await app.inject({
      method: "POST",
      url: "/api/imports/transactions",
      headers: { ...jsonHeaders, cookie },
      payload: { accountId: created.account.id, csv }
    });
    assert.equal(importedResponse.statusCode, 200);
    assert.deepEqual(bodyOf<{ imported: number; skipped: number; rows: number }>(importedResponse), { imported: 2, skipped: 0, rows: 2 });

    const duplicateResponse = await app.inject({
      method: "POST",
      url: "/api/imports/transactions",
      headers: { ...jsonHeaders, cookie },
      payload: { accountId: created.account.id, csv }
    });
    assert.equal(duplicateResponse.statusCode, 200);
    assert.deepEqual(bodyOf<{ imported: number; skipped: number; rows: number }>(duplicateResponse), { imported: 0, skipped: 2, rows: 2 });

    const invalidImport = await app.inject({
      method: "POST",
      url: "/api/imports/transactions",
      headers: { ...jsonHeaders, cookie },
      payload: { accountId: created.account.id, csv: "date,description,amount\nnope,Coffee,-4.00\n" }
    });
    assert.equal(invalidImport.statusCode, 400);
    assert.match(bodyOf<{ message: string }>(invalidImport).message, /Row 2/);

    const mixedOverview = await app.inject({ method: "GET", url: "/api/overview", headers: authHeaders });
    assert.equal(bodyOf<{ dataMode: string }>(mixedOverview).dataMode, "mixed");

    const status = await app.inject({ method: "GET", url: "/api/advisor/status", headers: authHeaders });
    assert.equal(status.statusCode, 200);
    const advisorStatus = bodyOf<{ mode: string; consentRequired: boolean; consentGranted: boolean }>(status);
    assert.equal(advisorStatus.mode, "offline");
    assert.equal(advisorStatus.consentRequired, false);
    assert.equal(advisorStatus.consentGranted, false);

    const noCsrfMessage = await app.inject({
      method: "POST",
      url: "/api/advisor/messages",
      headers: { cookie, "content-type": "application/json" },
      payload: { content: "Where did my money go?" }
    });
    assert.equal(noCsrfMessage.statusCode, 403);

    const answerResponse = await app.inject({
      method: "POST",
      url: "/api/advisor/messages",
      headers: { ...jsonHeaders, cookie },
      payload: { content: "How is my net worth trending?" }
    });
    assert.equal(answerResponse.statusCode, 200);
    const answer = bodyOf<{
      message: { content: string; run: { toolCalls: { name: string }[]; mode: string } };
    }>(answerResponse);
    assert.match(answer.message.content, /Local demo summary/);
    assert.equal(answer.message.run.mode, "offline");
    assert.equal(answer.message.run.toolCalls[0]?.name, "get_overview");

    const conversation = await app.inject({ method: "GET", url: "/api/advisor/messages", headers: authHeaders });
    const conv = bodyOf<{ conversationId: string; messages: { role: string }[] }>(conversation);
    assert.ok(conv.conversationId);
    assert.deepEqual(conv.messages.map((m) => m.role), ["user", "assistant"]);

    const connections = await app.inject({ method: "GET", url: "/api/connections", headers: authHeaders });
    const conns = bodyOf<{ connections: { provider: string }[]; providerReadiness: { plaidConfigured: boolean } }>(connections);
    assert.equal(conns.connections.filter((c) => c.provider === "demo").length, 6);
    assert.equal(conns.connections.filter((c) => c.provider === "manual").length, 1);
    assert.equal(conns.providerReadiness.plaidConfigured, false);

    const audit = await app.inject({ method: "GET", url: "/api/audit", headers: authHeaders });
    const auditBody = bodyOf<{ events: { action: string }[] }>(audit);
    const actions = auditBody.events.map((event) => event.action);
    assert.ok(actions.includes("auth.login"));
    assert.ok(actions.includes("account.manual.created"));
    assert.ok(actions.includes("transactions.imported"));
    assert.ok(actions.includes("advisor.run"));

    const logout = await app.inject({ method: "POST", url: "/api/auth/logout", headers: authHeaders });
    assert.equal(logout.statusCode, 204);
    const afterLogout = await app.inject({ method: "GET", url: "/api/auth/me", headers: authHeaders });
    assert.equal(afterLogout.statusCode, 401);
  } finally {
    await app.close();
    await db.close();
  }
});

test("connection routes wire Plaid start, complete, sync, and disconnect", async () => {
  const config = loadConfig({
    NODE_ENV: "test",
    APP_URL: "http://localhost:5173",
    API_PORT: "8787",
    AUTH_MODE: "dev",
    LLM_PROVIDER: "offline"
  });
  const db = await openTestDb();
  const calls: string[] = [];
  const fakePlaid = {
    async listTargetStatuses() {
      calls.push("listTargetStatuses");
      return [{ key: "truist", label: "Truist", productDescription: "Checking", connected: false, connectionId: null, connectionStatus: null, institutionName: null, lastSyncedAt: null }];
    },
    async startLink(userId: string, targetKey: string) {
      calls.push("start:" + userId + ":" + targetKey);
      return { sessionId: "plink_test", hostedLinkUrl: "https://hosted.plaid.test/session", institutionId: "ins_truist", institutionName: "Truist", targetKey, products: ["transactions"], expiresAt: "2026-12-20T00:00:00.000Z" };
    },
    async completeLink(userId: string, sessionId: string) {
      calls.push("complete:" + userId + ":" + sessionId);
      return { status: "completed" as const, connectionId: "con_fake", institutionName: "Truist", syncOk: true, syncError: null };
    },
    async syncConnection(connectionId: string) {
      calls.push("sync:" + connectionId);
      return { accounts: 2, transactions: 3, holdings: 0, skippedNonUsdAccounts: 0 };
    },
    async disconnect(connectionId: string, userId: string) {
      calls.push("disconnect:" + userId + ":" + connectionId);
      return { providerRevoked: true };
    }
  } as unknown as import("../src/server/plaid/service.ts").PlaidService;
  const fakeSnapTrade = {
    async startPortal(userId: string) {
      calls.push("snaptrade-start:" + userId);
      return { redirectUri: "https://app.snaptrade.test/portal" };
    },
    async syncFidelity() {
      calls.push("snaptrade-sync");
      return { accounts: 1, holdings: 2, skippedNonUsdAccounts: 0, skippedPositions: 0 };
    },
    async disconnectLocal(userId: string) {
      calls.push("snaptrade-remove:" + userId);
      return { removed: true };
    }
  } as unknown as import("../src/server/snaptrade/service.ts").SnapTradeService;
  const app = await buildApp({ db, config, staticDir: null, plaid: fakePlaid, snapTrade: fakeSnapTrade });
  try {
    const csrf = { "x-requested-with": "harbor", origin: "http://localhost:5173" };
    const jsonHeaders = { ...csrf, "content-type": "application/json" };
    const login = await app.inject({ method: "POST", url: "/api/auth/dev-login", payload: "{}", headers: jsonHeaders });
    const cookieHeader = login.headers["set-cookie"];
    const cookie = (Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader)?.split(";")[0] ?? "";
    const authHeaders = { ...csrf, cookie };

    const connections = await app.inject({ method: "GET", url: "/api/connections", headers: authHeaders });
    assert.equal(connections.statusCode, 200);
    const connectionBody = bodyOf<{ providerReadiness: { plaidConfigured: boolean; snapTradeConfigured: boolean }; plaidTargets: { key: string; connected: boolean }[] }>(connections);
    assert.equal(connectionBody.providerReadiness.plaidConfigured, true);
    assert.equal(connectionBody.providerReadiness.snapTradeConfigured, true);
    assert.equal(connectionBody.plaidTargets[0]?.key, "truist");
    assert.equal(connectionBody.plaidTargets[0]?.connected, false);

    const start = await app.inject({
      method: "POST",
      url: "/api/connections/plaid/start",
      headers: { ...jsonHeaders, cookie },
      payload: { targetKey: "truist" }
    });
    assert.equal(start.statusCode, 201);
    assert.equal(bodyOf<{ sessionId: string }>(start).sessionId, "plink_test");

    const complete = await app.inject({ method: "GET", url: "/api/connections/plaid/complete?session=plink_test", headers: authHeaders });
    assert.equal(complete.statusCode, 200);
    assert.equal(bodyOf<{ status: string }>(complete).status, "completed");

    const sync = await app.inject({
      method: "POST",
      url: "/api/connections/con_fake/sync",
      headers: { ...jsonHeaders, cookie },
      payload: {}
    });
    assert.equal(sync.statusCode, 200);
    assert.deepEqual(bodyOf<{ accounts: number; transactions: number }>(sync), { accounts: 2, transactions: 3, holdings: 0, skippedNonUsdAccounts: 0 });

    const disconnect = await app.inject({ method: "DELETE", url: "/api/connections/con_fake", headers: authHeaders });
    assert.equal(disconnect.statusCode, 200);
    assert.equal(bodyOf<{ providerRevoked: boolean }>(disconnect).providerRevoked, true);

    const snapStart = await app.inject({
      method: "POST",
      url: "/api/connections/snaptrade/start",
      headers: { ...jsonHeaders, cookie },
      payload: {}
    });
    assert.equal(snapStart.statusCode, 201);
    assert.equal(bodyOf<{ redirectUri: string }>(snapStart).redirectUri, "https://app.snaptrade.test/portal");
    const snapSync = await app.inject({
      method: "POST",
      url: "/api/connections/snaptrade/sync",
      headers: { ...jsonHeaders, cookie },
      payload: {}
    });
    assert.equal(snapSync.statusCode, 200);
    assert.deepEqual(bodyOf<{ accounts: number; holdings: number }>(snapSync), { accounts: 1, holdings: 2, skippedNonUsdAccounts: 0, skippedPositions: 0 });
    const snapRemove = await app.inject({ method: "DELETE", url: "/api/connections/snaptrade", headers: authHeaders });
    assert.equal(snapRemove.statusCode, 200);
    assert.equal(bodyOf<{ removed: boolean }>(snapRemove).removed, true);

    assert.equal(calls.includes("start:user_demo:truist"), true);
    assert.equal(calls.includes("snaptrade-start:user_demo"), true);
    assert.equal(calls.includes("snaptrade-sync"), true);
    assert.equal(calls.includes("snaptrade-remove:user_demo"), true);
    assert.equal(calls.includes("complete:user_demo:plink_test"), true);
    assert.equal(calls.includes("sync:con_fake"), true);
    assert.equal(calls.includes("disconnect:user_demo:con_fake"), true);
    const audit = await app.inject({ method: "GET", url: "/api/audit", headers: authHeaders });
    const actions = bodyOf<{ events: { action: string }[] }>(audit).events.map((event) => event.action);
    assert.ok(actions.includes("connection.plaid.synced"));
  } finally {
    await app.close();
    await db.close();
  }
});
