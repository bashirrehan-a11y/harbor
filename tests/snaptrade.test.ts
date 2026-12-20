import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { openTestDb, FIXED_NOW } from "./helpers.ts";
import type { Db } from "../src/server/db.ts";
import { DEMO_USER_ID } from "../src/server/seed.ts";
import {
  HttpSnapTradeClient,
  SnapTradeApiError,
  type SnapTradeAccountRecord,
  type SnapTradeAuthorizationRecord,
  type SnapTradeBalancesRecord,
  type SnapTradeClient,
  type SnapTradeCreatePortalParams,
  type SnapTradePositionsResult
} from "../src/server/snaptrade/client.ts";
import { SnapTradeService, SnapTradeServiceError } from "../src/server/snaptrade/service.ts";

const fidelityRead: SnapTradeAuthorizationRecord = {
  id: "auth-fidelity-read",
  name: "Fidelity",
  type: "read",
  disabled: false,
  brokerage: { id: "brokerage-fidelity", slug: "FIDELITY", name: "Fidelity", displayName: "Fidelity" }
};

const fidelityTrade: SnapTradeAuthorizationRecord = {
  id: "auth-fidelity-trade",
  name: "Fidelity trade",
  type: "trade",
  disabled: false,
  brokerage: { id: "brokerage-fidelity", slug: "FIDELITY", name: "Fidelity", displayName: "Fidelity" }
};

const robinhood: SnapTradeAuthorizationRecord = {
  id: "auth-robinhood",
  name: "Robinhood",
  type: "read",
  disabled: false,
  brokerage: { id: "brokerage-robinhood", slug: "ROBINHOOD", name: "Robinhood", displayName: "Robinhood" }
};

const readAccount: SnapTradeAccountRecord = {
  id: "snap-acc-1",
  connectionId: "auth-fidelity-read",
  kind: "investment",
  displayName: "Fidelity Brokerage",
  maskedAccountNumber: "****9911",
  institutionAccountId: "9911",
  rawType: "Brokerage",
  isPaper: false,
  netValueAmount: 100000.25,
  netValueCurrency: "USD"
};

const fallbackAccount: SnapTradeAccountRecord = {
  id: "snap-acc-2",
  connectionId: "auth-fidelity-read",
  kind: "investment",
  displayName: "Fidelity Roth IRA",
  maskedAccountNumber: "****2244",
  institutionAccountId: "2244",
  rawType: "Roth IRA",
  isPaper: false,
  netValueAmount: null,
  netValueCurrency: "USD"
};

const tradeAccount: SnapTradeAccountRecord = {
  ...readAccount,
  id: "snap-acc-trade",
  connectionId: "auth-fidelity-trade",
  displayName: "Fidelity Trading",
  maskedAccountNumber: "****8888"
};

const robinhoodAccount: SnapTradeAccountRecord = {
  ...readAccount,
  id: "snap-acc-robinhood",
  connectionId: "auth-robinhood",
  displayName: "Robinhood Individual",
  maskedAccountNumber: "****7777"
};

const nonUsdAccount: SnapTradeAccountRecord = {
  ...readAccount,
  id: "snap-acc-cad",
  displayName: "Fidelity Canada",
  maskedAccountNumber: "****6666",
  netValueAmount: 1234,
  netValueCurrency: "CAD"
};

const depositAccount: SnapTradeAccountRecord = {
  ...readAccount,
  id: "snap-acc-deposit",
  kind: "deposit",
  displayName: "Fidelity Cash Management",
  maskedAccountNumber: "****5555"
};

const vtiPositions: SnapTradePositionsResult = {
  asOf: "2026-12-18T14:30:00.000Z",
  positions: [
    {
      instrumentId: "inst-vti",
      kind: "etf",
      symbol: "VTI",
      description: "Vanguard Total Stock Market ETF",
      units: 10,
      price: 290.5,
      costBasis: 250,
      currency: "USD"
    },
    {
      instrumentId: "inst-aapl",
      kind: "stock",
      symbol: "AAPL",
      description: "Apple Inc.",
      units: 2,
      price: 190,
      costBasis: 120,
      currency: "USD"
    },
    {
      instrumentId: "inst-option",
      kind: "option",
      symbol: "AAPL 260116C00200000",
      description: "Apple call option",
      units: 1,
      price: 12,
      costBasis: 8,
      currency: "USD"
    }
  ]
};

class FakeSnapTradeClient implements SnapTradeClient {
  calls: string[] = [];
  authorizations: SnapTradeAuthorizationRecord[] = [fidelityRead];
  accounts: SnapTradeAccountRecord[] = [readAccount, fallbackAccount, tradeAccount, robinhoodAccount, nonUsdAccount, depositAccount];
  positions = new Map<string, SnapTradePositionsResult>([
    ["snap-acc-1", vtiPositions],
    ["snap-acc-2", { asOf: "2026-12-18T14:30:00.000Z", positions: [] }],
    ["snap-acc-trade", { asOf: null, positions: [] }],
    ["snap-acc-robinhood", { asOf: null, positions: [] }]
  ]);
  balances = new Map<string, SnapTradeBalancesRecord>([
    ["snap-acc-2", { netValueAmount: 5000, netValueCurrency: "USD", cashUsd: 500, asOf: "2026-12-18T14:30:00.000Z" }]
  ]);
  portalRequests: SnapTradeCreatePortalParams[] = [];
  portalRedirect = "https://app.snaptrade.com/portal/test";

  async createPortalUrl(params: SnapTradeCreatePortalParams): Promise<{ redirectUri: string }> {
    this.calls.push("createPortalUrl");
    this.portalRequests.push(params);
    return { redirectUri: this.portalRedirect };
  }
  async listAuthorizations(): Promise<SnapTradeAuthorizationRecord[]> {
    this.calls.push("listAuthorizations");
    return this.authorizations;
  }
  async listAccounts(): Promise<SnapTradeAccountRecord[]> {
    this.calls.push("listAccounts");
    return this.accounts;
  }
  async listPositions(accountId: string): Promise<SnapTradePositionsResult> {
    this.calls.push("listPositions:" + accountId);
    return this.positions.get(accountId) ?? { positions: [], asOf: null };
  }
  async getBalances(accountId: string): Promise<SnapTradeBalancesRecord> {
    this.calls.push("getBalances:" + accountId);
    return this.balances.get(accountId) ?? { netValueAmount: null, netValueCurrency: null, cashUsd: null, asOf: null };
  }
}

function serviceFor(db: Db, fake: FakeSnapTradeClient): SnapTradeService {
  return new SnapTradeService({ db, client: fake, appUrl: "https://finance.home.arpa", now: () => FIXED_NOW });
}

async function expectSnapTradeError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof SnapTradeServiceError, "expected SnapTradeServiceError, got " + String(error));
    assert.equal(error.code, code);
    return true;
  });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      result[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  return value;
}

test("SnapTrade client signs personal-key requests and uses only read endpoints", async () => {
  const requests: { url: string; method: string; body: string | null; headers: Headers }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    requests.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? String(init.body) : null,
      headers: new Headers(init?.headers)
    });
    const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    if (url.includes("/snapTrade/login")) return json({ redirectURI: "https://app.snaptrade.com/portal/abc", sessionId: "session-1" });
    if (url.includes("/authorizations")) return json([{ id: "auth-1", name: "Fidelity", type: "read", disabled: false, brokerage: { id: "b-1", slug: "FIDELITY", name: "Fidelity", display_name: "Fidelity" } }]);
    if (url.includes("/accounts/all")) return json({ results: [{ id: "acc-1", connection_id: "auth-1", kind: "investment", display_name: "Fidelity Brokerage", masked_account_number: "****9911", raw_type: "Brokerage", is_paper: false, net_value: { amount: 1000.25, currency: "USD" } }] });
    if (url.includes("/positions/all")) return json({ results: [{ instrument: { id: "inst-1", kind: "etf", symbol: "VTI", description: "Vanguard Total Stock Market ETF", currency: "USD" }, units: "2.5", price: "290.50", cost_basis: "250.00", currency: "USD" }], data_freshness: { as_of: "2026-12-18T14:30:00.000Z" } });
    if (url.includes("/balances/v2")) return json({ account_id: "acc-1", net_value: { amount: "1000.25", currency: "USD" }, cash: [{ currency: "USD", amount: "50.00" }], buying_power: null, margin: null, cash_or_margin: "cash", data_freshness: { as_of: "2026-12-18T14:30:00.000Z" } });
    return json({ error: "unexpected route", detail: "unexpected route" }, 500);
  };
  const timestampSeconds = 1715123456;
  const client = new HttpSnapTradeClient({
    clientId: "personal-client",
    consumerKey: "personal-consumer-key",
    baseUrl: "https://api.snaptrade.test",
    fetchImpl: fakeFetch,
    now: () => new Date(timestampSeconds * 1000)
  });

  const portal = await client.createPortalUrl({ customRedirect: "https://finance.home.arpa/connections" });
  assert.equal(portal.redirectUri, "https://app.snaptrade.com/portal/abc");
  const loginRequest = requests[0];
  assert.ok(loginRequest);
  assert.equal(loginRequest.method, "POST");
  assert.equal(loginRequest.url, "https://api.snaptrade.test/snapTrade/login?clientId=personal-client&timestamp=" + timestampSeconds);
  assert.equal(loginRequest.headers.get("signature") !== null, true);
  assert.equal(loginRequest.headers.get("content-type"), "application/json");
  const loginBody = JSON.parse(loginRequest.body ?? "{}") as Record<string, unknown>;
  assert.equal(loginBody.broker, "FIDELITY");
  assert.equal(loginBody.connectionType, "read");
  assert.equal(loginBody.immediateRedirect, true);
  assert.equal(loginBody.customRedirect, "https://finance.home.arpa/connections");
  assert.equal("userId" in loginBody || "userSecret" in loginBody, false);
  const expectedQuery = "clientId=personal-client&timestamp=" + timestampSeconds;
  const expectedPayload = canonical({ content: loginBody, path: "/snapTrade/login", query: expectedQuery });
  const expectedSignature = createHmac("sha256", "personal-consumer-key").update(JSON.stringify(expectedPayload)).digest("base64");
  assert.equal(loginRequest.headers.get("signature"), expectedSignature);

  const authorizations = await client.listAuthorizations();
  assert.equal(authorizations[0]?.brokerage.slug, "FIDELITY");
  const authRequest = requests[1];
  assert.ok(authRequest);
  assert.equal(authRequest.method, "GET");
  assert.equal(authRequest.url, "https://api.snaptrade.test/authorizations?clientId=personal-client&timestamp=" + timestampSeconds);
  const authPayload = canonical({ content: null, path: "/authorizations", query: expectedQuery });
  assert.equal(authRequest.headers.get("signature"), createHmac("sha256", "personal-consumer-key").update(JSON.stringify(authPayload)).digest("base64"));

  const accounts = await client.listAccounts();
  assert.equal(accounts[0]?.displayName, "Fidelity Brokerage");
  assert.equal(accounts[0]?.netValueAmount, 1000.25);

  const positions = await client.listPositions("acc-1");
  assert.equal(positions.asOf, "2026-12-18T14:30:00.000Z");
  assert.equal(positions.positions[0]?.units, 2.5);
  assert.equal(positions.positions[0]?.price, 290.5);
  assert.equal(positions.positions[0]?.costBasis, 250);

  const balances = await client.getBalances("acc-1");
  assert.equal(balances.netValueAmount, 1000.25);
  assert.equal(balances.cashUsd, 50);
  assert.equal(requests.some((request) => /trading|orders|placeOrder/.test(request.url)), false);
});

test("SnapTrade sync reads only read-type Fidelity investment accounts", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakeSnapTradeClient();
    fake.authorizations = [fidelityRead, fidelityTrade, robinhood];
    const service = serviceFor(db, fake);
    const started = await service.startPortal(DEMO_USER_ID);
    assert.equal(started.redirectUri, "https://app.snaptrade.com/portal/test");
    assert.equal(fake.portalRequests[0]?.customRedirect, "https://finance.home.arpa/connections");

    const summary = await service.syncFidelity();
    assert.equal(summary.accounts, 2);
    assert.equal(summary.holdings, 2);
    assert.equal(summary.skippedNonUsdAccounts, 1);
    assert.equal(summary.skippedPositions, 1);

    const connection = await db.query<{ provider: string; targetKey: string; readOnly: boolean; authMethod: string; institutionName: string; status: string }>(
      'SELECT provider, target_key AS "targetKey", read_only AS "readOnly", auth_method AS "authMethod", institution_name AS "institutionName", status FROM connections WHERE id = $1',
      ["con_snaptrade_fidelity"]
    );
    assert.deepEqual(connection[0], {
      provider: "snaptrade",
      targetKey: "fidelity",
      readOnly: true,
      authMethod: "oauth",
      institutionName: "Fidelity",
      status: "connected"
    });

    const accounts = await db.query<{ providerAccountId: string; name: string; type: string; currentBalanceCents: number; availableBalanceCents: number | null }>(
      'SELECT provider_account_id AS "providerAccountId", name, type, current_balance_cents AS "currentBalanceCents", available_balance_cents AS "availableBalanceCents" FROM accounts WHERE connection_id = $1 ORDER BY provider_account_id',
      ["con_snaptrade_fidelity"]
    );
    assert.deepEqual(accounts.map((account) => account.providerAccountId), ["snap-acc-1", "snap-acc-2"]);
    assert.equal(accounts[0]?.type, "investment");
    assert.equal(accounts[0]?.currentBalanceCents, 10000025);
    assert.equal(accounts[1]?.currentBalanceCents, 500000);
    assert.equal(accounts[1]?.availableBalanceCents, 50000);
    assert.equal(accounts.some((account) => account.providerAccountId === "snap-acc-trade"), false);
    assert.equal(accounts.some((account) => account.providerAccountId === "snap-acc-robinhood"), false);
    assert.equal(accounts.some((account) => account.providerAccountId === "snap-acc-cad"), false);
    assert.equal(accounts.some((account) => account.providerAccountId === "snap-acc-deposit"), false);
    assert.equal(fake.calls.includes("getBalances:snap-acc-2"), true);

    const holdings = await db.query<{ ticker: string; accountName: string; quantity: number; marketValueCents: number; costBasisCents: number; asOfDate: string }>(
      `SELECT s.ticker, a.name AS "accountName", h.quantity, h.market_value_cents AS "marketValueCents",
              h.cost_basis_cents AS "costBasisCents", h.as_of_date::text AS "asOfDate"
         FROM holdings h JOIN securities s ON s.id = h.security_id JOIN accounts a ON a.id = h.account_id
        WHERE a.connection_id = $1 ORDER BY s.ticker`,
      ["con_snaptrade_fidelity"]
    );
    assert.deepEqual(holdings.map((holding) => holding.ticker), ["AAPL", "VTI"]);
    const vti = holdings.find((holding) => holding.ticker === "VTI");
    assert.equal(vti?.quantity, 10);
    assert.equal(vti?.marketValueCents, 290500);
    assert.equal(vti?.costBasisCents, 250000);
    assert.equal(vti?.asOfDate, "2026-12-18");
    assert.equal(holdings.some((holding) => holding.ticker.includes("C00")), false);

    const securities = await db.query<{ provider: string; assetType: string }>(
      'SELECT provider, asset_type AS "assetType" FROM securities WHERE provider = $1 ORDER BY provider_security_id',
      ["snaptrade"]
    );
    assert.equal(securities.length, 2);
    assert.deepEqual(securities.map((security) => security.assetType).sort(), ["equity", "etf"]);

    const snapshotCount = await db.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM balance_snapshots WHERE account_id IN (SELECT id FROM accounts WHERE connection_id = $1) AND snapshot_date = $2::date",
      ["con_snaptrade_fidelity", "2026-12-19"]
    );
    assert.equal(snapshotCount[0]?.count, 2);

    // A second sync updates holdings rather than duplicating them.
    fake.positions.set("snap-acc-1", {
      asOf: "2026-12-19T10:00:00.000Z",
      positions: [{ ...vtiPositions.positions[0]!, price: 300 }]
    });
    const second = await service.syncFidelity();
    assert.equal(second.accounts, 2);
    assert.equal(second.holdings, 1);
    const updated = await db.query<{ marketValueCents: number; asOfDate: string }>(
      `SELECT h.market_value_cents AS "marketValueCents", h.as_of_date::text AS "asOfDate"
         FROM holdings h JOIN securities s ON s.id = h.security_id
        WHERE s.ticker = 'VTI' AND h.account_id = 'acct_snaptrade_snap-acc-1'`
    );
    assert.equal(updated[0]?.marketValueCents, 300000);
    assert.equal(updated[0]?.asOfDate, "2026-12-19");

    const removed = await service.disconnectLocal(DEMO_USER_ID);
    assert.equal(removed.removed, true);
    const remaining = await db.query("SELECT 1 FROM connections WHERE id = $1", ["con_snaptrade_fidelity"]);
    assert.equal(remaining.length, 0);
    const remainingAccounts = await db.query("SELECT 1 FROM accounts WHERE connection_id = $1", ["con_snaptrade_fidelity"]);
    assert.equal(remainingAccounts.length, 0);
  } finally {
    await db.close();
  }
});

test("SnapTrade refuses non-Fidelity and trade-only Fidelity connections", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakeSnapTradeClient();
    const service = serviceFor(db, fake);
    fake.authorizations = [robinhood];
    await expectSnapTradeError(service.syncFidelity(), "snaptrade_not_connected");
    fake.authorizations = [fidelityTrade];
    await expectSnapTradeError(service.syncFidelity(), "snaptrade_read_only_required");
    const connections = await db.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM connections WHERE provider = 'snaptrade'");
    assert.equal(connections[0]?.count, 0);
  } finally {
    await db.close();
  }
});

test("SnapTrade client surfaces API errors without exposing secrets", async () => {
  const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ statusCode: 401, error: "INVALID_CREDENTIALS", detail: "Bad signature" }), { status: 401, headers: { "content-type": "application/json" } });
  const client = new HttpSnapTradeClient({ clientId: "client", consumerKey: "secret-key", baseUrl: "https://api.snaptrade.test", fetchImpl: fakeFetch });
  await assert.rejects(
    () => client.listAuthorizations(),
    (error: unknown) => {
      assert.ok(error instanceof SnapTradeApiError);
      assert.equal(error.status, 401);
      assert.match(error.message, /Bad signature/);
      assert.doesNotMatch(error.message, /secret-key/);
      return true;
    }
  );
});
