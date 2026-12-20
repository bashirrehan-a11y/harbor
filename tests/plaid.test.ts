import { test } from "node:test";
import assert from "node:assert/strict";
import { openTestDb, FIXED_NOW } from "./helpers.ts";
import type { Db } from "../src/server/db.ts";
import { DEMO_USER_ID } from "../src/server/seed.ts";
import { HttpPlaidClient, PlaidApiError } from "../src/server/plaid/client.ts";
import type {
  PlaidAccountRecord,
  PlaidApiClient,
  PlaidCreateLinkParams,
  PlaidInstitutionRecord,
  PlaidInvestmentsResult,
  PlaidItemRecord,
  PlaidLinkCreateResult,
  PlaidLinkSessionResult,
  PlaidSearchParams,
  PlaidTransactionsSyncResult
} from "../src/server/plaid/client.ts";
import { PlaidService, PlaidServiceError } from "../src/server/plaid/service.ts";

const truistInstitution: PlaidInstitutionRecord = {
  institution_id: "ins_truist",
  name: "Truist",
  oauth: true,
  products: ["transactions", "balance"],
  country_codes: ["US"]
};

const checkingAccount: PlaidAccountRecord = {
  accountId: "plaid-acc-checking",
  name: "Truist Checking",
  officialName: "TRUIST CHECKING",
  mask: "2211",
  type: "depository",
  subtype: "checking",
  current: 5421.67,
  available: 5400,
  isoCurrencyCode: "USD",
  unofficialCurrencyCode: null
};

const creditAccount: PlaidAccountRecord = {
  accountId: "plaid-acc-card",
  name: "Credit Card",
  officialName: "CREDIT CARD",
  mask: "3344",
  type: "credit",
  subtype: "credit card",
  current: 812.34,
  available: 9187.66,
  isoCurrencyCode: "USD",
  unofficialCurrencyCode: null
};

const bankItem: PlaidItemRecord = {
  itemId: "item-bank-1",
  institutionId: "ins_truist",
  institutionName: "Truist",
  products: ["transactions"],
  availableProducts: [],
  billedProducts: ["transactions"]
};

const bankTransactionsPageOne: PlaidTransactionsSyncResult = {
  added: [
    {
      transactionId: "txn-1",
      accountId: "plaid-acc-checking",
      amount: 25.5,
      date: "2026-12-18",
      authorizedDate: null,
      name: "Coffee Shop",
      merchantName: "Coffee Shop",
      pending: false,
      primaryCategory: "FOOD_AND_DRINK",
      detailedCategory: "FOOD_AND_DRINK_COFFEE",
      isoCurrencyCode: "USD"
    },
    {
      transactionId: "txn-2",
      accountId: "plaid-acc-checking",
      amount: -2450,
      date: "2026-12-15",
      authorizedDate: "2026-12-15",
      name: "Payroll",
      merchantName: null,
      pending: false,
      primaryCategory: "INCOME",
      detailedCategory: "INCOME_WAGES",
      isoCurrencyCode: "USD"
    }
  ],
  modified: [],
  removedTransactionIds: [],
  nextCursor: "cursor-1",
  hasMore: true
};

const bankTransactionsPageTwo: PlaidTransactionsSyncResult = {
  added: [
    {
      transactionId: "txn-3",
      accountId: "plaid-acc-card",
      amount: 100,
      date: "2026-12-11",
      authorizedDate: null,
      name: "Card payment",
      merchantName: null,
      pending: false,
      primaryCategory: "LOAN_PAYMENTS",
      detailedCategory: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
      isoCurrencyCode: "USD"
    },
    {
      transactionId: "txn-4",
      accountId: "plaid-acc-checking",
      amount: 50,
      date: "2026-12-10",
      authorizedDate: null,
      name: "Transfer out",
      merchantName: null,
      pending: false,
      primaryCategory: "TRANSFER_OUT",
      detailedCategory: "TRANSFER_OUT_SAVINGS",
      isoCurrencyCode: "USD"
    }
  ],
  modified: [],
  removedTransactionIds: [],
  nextCursor: "cursor-2",
  hasMore: false
};

const etradeInstitution: PlaidInstitutionRecord = {
  institution_id: "ins_etrade",
  name: "E*TRADE from Morgan Stanley",
  oauth: true,
  products: ["investments", "balance"],
  country_codes: ["US"]
};

const etradeAccount: PlaidAccountRecord = {
  accountId: "plaid-acc-brokerage",
  name: "E*TRADE Brokerage",
  officialName: "E*TRADE SECURITIES",
  mask: "9900",
  type: "investment",
  subtype: "brokerage",
  current: 2905,
  available: null,
  isoCurrencyCode: "USD",
  unofficialCurrencyCode: null
};

const etradeItem: PlaidItemRecord = {
  itemId: "item-etrade-1",
  institutionId: "ins_etrade",
  institutionName: "E*TRADE from Morgan Stanley",
  products: ["investments"],
  availableProducts: [],
  billedProducts: ["investments"]
};

const etradeInvestments: PlaidInvestmentsResult = {
  securities: [
    {
      securityId: "plaid-sec-vti",
      tickerSymbol: "VTI",
      name: "Vanguard Total Stock Market ETF",
      type: "etf",
      closePrice: 290.5,
      isoCurrencyCode: "USD"
    }
  ],
  holdings: [
    {
      accountId: "plaid-acc-brokerage",
      securityId: "plaid-sec-vti",
      quantity: 10,
      institutionPrice: 290.5,
      institutionValue: 2905,
      costBasis: 2500,
      isoCurrencyCode: "USD"
    }
  ]
};

class FakePlaidClient implements PlaidApiClient {
  calls: string[] = [];
  institutions: PlaidInstitutionRecord[] = [truistInstitution];
  linkResult: PlaidLinkSessionResult = { publicToken: null, finished: false, exitMessage: null };
  linkCreateRequests: PlaidCreateLinkParams[] = [];
  accounts: PlaidAccountRecord[] = [];
  transactionPages: PlaidTransactionsSyncResult[] = [];
  investments: PlaidInvestmentsResult = { holdings: [], securities: [] };
  item: PlaidItemRecord = bankItem;
  exchangeResult = { accessToken: "access-sandbox-token", itemId: "item-bank-1" };
  usedPublicTokens = new Set<string>();
  usedAccessTokens: string[] = [];
  removedAccessTokens: string[] = [];
  cursors: (string | undefined)[] = [];
  linkTokens: string[] = [];

  async searchInstitutions(_params: PlaidSearchParams): Promise<PlaidInstitutionRecord[]> {
    this.calls.push("searchInstitutions");
    return this.institutions;
  }
  async getInstitution(institutionId: string, _countryCodes: string[]): Promise<PlaidInstitutionRecord> {
    this.calls.push("getInstitution");
    return this.institutions.find((institution) => institution.institution_id === institutionId) ?? this.institutions[0] as PlaidInstitutionRecord;
  }
  async createHostedLinkToken(params: PlaidCreateLinkParams): Promise<PlaidLinkCreateResult> {
    this.calls.push("createHostedLinkToken");
    this.linkCreateRequests.push(params);
    return {
      linkToken: "link-sandbox-secret-token",
      hostedLinkUrl: "https://hosted.plaid.test/session/abc",
      expiration: new Date(Date.now() + 30 * 60 * 1000).toISOString()
    };
  }
  async getLinkSession(linkToken: string): Promise<PlaidLinkSessionResult> {
    this.calls.push("getLinkSession");
    this.linkTokens.push(linkToken);
    return this.linkResult;
  }
  async exchangePublicToken(publicToken: string): Promise<{ accessToken: string; itemId: string }> {
    this.calls.push("exchangePublicToken");
    if (this.usedPublicTokens.has(publicToken)) throw new PlaidApiError("public token already exchanged", { status: 400 });
    this.usedPublicTokens.add(publicToken);
    return this.exchangeResult;
  }
  async getItem(accessToken: string): Promise<PlaidItemRecord> {
    this.calls.push("getItem");
    this.usedAccessTokens.push(accessToken);
    return this.item;
  }
  async removeItem(accessToken: string): Promise<void> {
    this.calls.push("removeItem");
    this.removedAccessTokens.push(accessToken);
  }
  async getAccounts(accessToken: string): Promise<PlaidAccountRecord[]> {
    this.calls.push("getAccounts");
    this.usedAccessTokens.push(accessToken);
    return this.accounts;
  }
  async syncTransactions(accessToken: string, cursor?: string): Promise<PlaidTransactionsSyncResult> {
    this.calls.push("syncTransactions");
    this.usedAccessTokens.push(accessToken);
    this.cursors.push(cursor);
    const page = this.transactionPages.shift();
    if (!page) return { added: [], modified: [], removedTransactionIds: [], nextCursor: cursor ?? "empty", hasMore: false };
    return page;
  }
  async getInvestments(accessToken: string): Promise<PlaidInvestmentsResult> {
    this.calls.push("getInvestments");
    this.usedAccessTokens.push(accessToken);
    return this.investments;
  }
}

function serviceFor(db: Db, fake: FakePlaidClient): PlaidService {
  return new PlaidService({
    db,
    client: fake,
    tokenEncryptionKey: Buffer.alloc(32, 11),
    appName: "Harbor",
    appUrl: "https://finance.home.arpa",
    now: () => FIXED_NOW
  });
}

async function expectServiceError(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof PlaidServiceError, "expected PlaidServiceError, got " + String(error));
    assert.equal(error.code, code);
    return true;
  });
}

test("HttpPlaidClient sends read-only requests with the required Hosted Link fields", async () => {
  const requests: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    requests.push({ url, headers: new Headers(init?.headers), body });
    const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/link/token/create")) {
      return json({ link_token: "link-sandbox-test", hosted_link_url: "https://hosted.plaid.test/session", expiration: "2026-12-20T00:00:00Z", request_id: "req" });
    }
    if (url.endsWith("/transactions/sync")) {
      return json({
        added: [{ transaction_id: "txn-1", account_id: "acc-1", amount: 12.34, date: "2026-12-01", name: "Coffee", merchant_name: "Coffee", pending: false, personal_finance_category: { primary: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_COFFEE" }, iso_currency_code: "USD" }],
        modified: [],
        removed: [],
        next_cursor: "cursor-1",
        has_more: false,
        request_id: "req"
      });
    }
    if (url.endsWith("/investments/holdings/get")) {
      return json({
        holdings: [{ account_id: "acc-1", security_id: "sec-1", quantity: 2, institution_price: 10, institution_value: 20, cost_basis: 15, iso_currency_code: "USD" }],
        securities: [{ security_id: "sec-1", ticker_symbol: "VTI", name: "Vanguard Total Stock Market ETF", type: "etf", close_price: 10, iso_currency_code: "USD" }],
        request_id: "req"
      });
    }
    return json({ error_type: "API_ERROR", error_code: "UNEXPECTED", error_message: "unexpected test route", request_id: "req" }, 500);
  };
  const client = new HttpPlaidClient({ clientId: "client-id", secret: "secret", baseUrl: "https://sandbox.plaid.com", fetchImpl: fakeFetch });

  const link = await client.createHostedLinkToken({
    clientName: "Harbor",
    language: "en",
    countryCodes: ["US"],
    products: ["transactions"],
    clientUserId: "user_demo",
    institutionId: "ins_truist",
    completionRedirectUri: "https://finance.home.arpa/connections?plaid_session=plink_1"
  });
  assert.equal(link.linkToken, "link-sandbox-test");
  assert.equal(link.hostedLinkUrl, "https://hosted.plaid.test/session");
  const createRequest = requests[0];
  assert.ok(createRequest);
  assert.equal(createRequest.url, "https://sandbox.plaid.com/link/token/create");
  assert.equal(createRequest.headers.get("plaid-client-id"), "client-id");
  assert.equal(createRequest.headers.get("plaid-secret"), "secret");
  assert.equal(createRequest.headers.get("plaid-version"), "2020-09-14");
  assert.deepEqual(createRequest.body.products, ["transactions"]);
  assert.equal(createRequest.body.redirect_uri, undefined);
  assert.equal((createRequest.body.hosted_link as Record<string, unknown>).completion_redirect_uri, "https://finance.home.arpa/connections?plaid_session=plink_1");
  assert.equal("optional_products" in createRequest.body, false);

  const transactions = await client.syncTransactions("access-sandbox-token", "cursor-0");
  assert.equal(transactions.added.length, 1);
  assert.equal(transactions.added[0]?.transactionId, "txn-1");
  assert.equal(transactions.added[0]?.primaryCategory, "FOOD_AND_DRINK");
  assert.equal(requests[1]?.body.cursor, "cursor-0");
  assert.equal(requests[1]?.body.access_token, "access-sandbox-token");

  const investments = await client.getInvestments("access-sandbox-token");
  assert.equal(investments.holdings[0]?.institutionValue, 20);
  assert.equal(investments.securities[0]?.tickerSymbol, "VTI");
});

test("Plaid start is OAuth-only and encrypts Hosted Link state at rest", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    const service = serviceFor(db, fake);
    fake.institutions = [{ ...truistInstitution, oauth: false }];
    await expectServiceError(service.startLink(DEMO_USER_ID, "truist"), "oauth_required");
    assert.equal(fake.calls.includes("createHostedLinkToken"), false);

    fake.institutions = [truistInstitution];
    const started = await service.startLink(DEMO_USER_ID, "truist");
    assert.equal(started.targetKey, "truist");
    assert.equal(fake.linkCreateRequests.length, 1);
    const request = fake.linkCreateRequests[0];
    assert.ok(request);
    assert.deepEqual(request.products, ["transactions"]);
    assert.equal(request.institutionId, "ins_truist");
    assert.match(request.completionRedirectUri, /^https:\/\/finance\.home\.arpa\/connections\?plaid_session=plink_/);
    assert.equal((await service.listTargetStatuses()).find((target) => target.key === "truist")?.connected, false);

    const sessionRows = await db.query<{ encryptedLinkToken: string }>(
      'SELECT encrypted_link_token AS "encryptedLinkToken" FROM provider_link_sessions WHERE id = $1',
      [started.sessionId]
    );
    assert.ok(sessionRows[0]);
    assert.doesNotMatch(sessionRows[0].encryptedLinkToken, /link-sandbox-secret-token/);
    assert.match(sessionRows[0].encryptedLinkToken, /^v1\./);
  } finally {
    await db.close();
  }
});

test("Plaid completion syncs checking, credit, and transactions with a cursor", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    fake.accounts = [checkingAccount, creditAccount];
    fake.transactionPages = [bankTransactionsPageOne, bankTransactionsPageTwo];
    fake.linkResult = { publicToken: "public-sandbox-bank", finished: true, exitMessage: null };
    const service = serviceFor(db, fake);
    const started = await service.startLink(DEMO_USER_ID, "truist");
    const completed = await service.completeLink(DEMO_USER_ID, started.sessionId);
    assert.equal(completed.status, "completed");
    if (completed.status !== "completed") throw new Error("expected completed");
    assert.equal(completed.syncOk, true);
    assert.equal(completed.institutionName, "Truist");
    assert.deepEqual(fake.cursors, [undefined, "cursor-1"]);
    assert.equal(fake.linkTokens[0], "link-sandbox-secret-token");
    assert.equal(fake.usedAccessTokens.includes("access-sandbox-token"), true);

    const connections = await db.query<{ id: string; provider: string; authMethod: string; readOnly: boolean; status: string; syncState: unknown; lastSyncError: string | null }>(
      'SELECT id, provider, auth_method AS "authMethod", read_only AS "readOnly", status, sync_state AS "syncState", last_sync_error AS "lastSyncError" FROM connections WHERE id = $1',
      [completed.connectionId]
    );
    assert.equal(connections[0]?.provider, "plaid");
    assert.equal(connections[0]?.authMethod, "oauth");
    assert.equal(connections[0]?.readOnly, true);
    assert.equal(connections[0]?.status, "connected");
    assert.equal(connections[0]?.lastSyncError, null);
    const state = typeof connections[0]?.syncState === "string" ? JSON.parse(connections[0].syncState) : connections[0]?.syncState as Record<string, unknown>;
    assert.equal(state.transactionsCursor, "cursor-2");

    const accounts = await db.query<{ name: string; type: string; subtype: string | null; isLiability: boolean; currentBalanceCents: string | number; mask: string | null }>(
      'SELECT name, type, subtype, is_liability AS "isLiability", current_balance_cents AS "currentBalanceCents", mask FROM accounts WHERE connection_id = $1 ORDER BY name',
      [completed.connectionId]
    );
    assert.equal(accounts.length, 2);
    assert.equal(accounts.some((account) => account.type === "credit" && account.isLiability === true && account.subtype === "credit_card"), true);
    assert.equal(accounts.find((account) => account.name === "Truist Checking")?.currentBalanceCents, 542167);

    const credentials = await db.query<{ encryptedPayload: string }>(
      'SELECT encrypted_payload AS "encryptedPayload" FROM provider_credentials WHERE connection_id = $1',
      [completed.connectionId]
    );
    assert.ok(credentials[0]);
    assert.doesNotMatch(credentials[0].encryptedPayload, /access-sandbox-token/);

    const transactions = await db.query<{ id: string; amountCents: string | number; category: string; accountId: string }>(
      `SELECT id, amount_cents AS "amountCents", category, account_id AS "accountId" FROM transactions WHERE id LIKE 'txn_plaid_%' ORDER BY id`
    );
    assert.equal(transactions.length, 4);
    const byId = new Map(transactions.map((transaction) => [transaction.id, transaction]));
    assert.equal(byId.get("txn_plaid_txn-1")?.category, "Dining");
    assert.equal(Number(byId.get("txn_plaid_txn-1")?.amountCents), -2550);
    assert.equal(byId.get("txn_plaid_txn-2")?.category, "Payroll");
    assert.equal(Number(byId.get("txn_plaid_txn-2")?.amountCents), 245000);
    assert.equal(byId.get("txn_plaid_txn-3")?.category, "Credit Card Payment");
    assert.equal(byId.get("txn_plaid_txn-4")?.category, "Transfer");

    const snapshots = await db.query<{ count: number }>(
      "SELECT COUNT(*)::int AS count FROM balance_snapshots WHERE account_id IN (SELECT id FROM accounts WHERE connection_id = $1) AND snapshot_date = $2::date",
      [completed.connectionId, "2026-12-19"]
    );
    assert.equal(snapshots[0]?.count, 2);

    // A reconnect for the same institution must be rejected while a connection exists.
    await expectServiceError(service.startLink(DEMO_USER_ID, "truist"), "already_connected");
    assert.equal((await service.listTargetStatuses()).find((target) => target.key === "truist")?.connected, true);

    // Next sync uses the stored cursor, applies a modified transaction, and removes one.
    fake.transactionPages = [
      {
        added: [],
        modified: [
          {
            ...bankTransactionsPageOne.added[0]!,
            amount: 30.5,
            primaryCategory: "FOOD_AND_DRINK",
            detailedCategory: "FOOD_AND_DRINK_RESTAURANT"
          }
        ],
        removedTransactionIds: ["txn-2"],
        nextCursor: "cursor-3",
        hasMore: false
      }
    ];
    const summary = await service.syncConnection(completed.connectionId);
    assert.equal(summary.transactions, 1);
    assert.deepEqual(fake.cursors.slice(-1), ["cursor-2"]);
    const updated = await db.query<{ amountCents: string | number; category: string }>(
      'SELECT amount_cents AS "amountCents", category FROM transactions WHERE id = $1',
      ["txn_plaid_txn-1"]
    );
    assert.equal(Number(updated[0]?.amountCents), -3050);
    assert.equal(updated[0]?.category, "Dining");
    const removed = await db.query("SELECT 1 FROM transactions WHERE id = 'txn_plaid_txn-2'");
    assert.equal(removed.length, 0);
    const updatedStateRows = await db.query<{ syncState: unknown }>('SELECT sync_state AS "syncState" FROM connections WHERE id = $1', [completed.connectionId]);
    const updatedState = typeof updatedStateRows[0]?.syncState === "string" ? JSON.parse(updatedStateRows[0].syncState) : updatedStateRows[0]?.syncState as Record<string, unknown>;
    assert.equal(updatedState.transactionsCursor, "cursor-3");

    // A second process (the sync worker) must not start while a lease is held.
    await db.query("UPDATE connections SET sync_locked_until = now() + interval '5 minutes' WHERE id = $1", [completed.connectionId]);
    await expectServiceError(service.syncConnection(completed.connectionId), "sync_in_progress");
    await db.query("UPDATE connections SET sync_locked_until = NULL WHERE id = $1", [completed.connectionId]);
  } finally {
    await db.close();
  }
});

test("Plaid completion for E*TRADE syncs investments and never calls transactions sync", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    fake.institutions = [etradeInstitution];
    fake.item = etradeItem;
    fake.accounts = [etradeAccount];
    fake.investments = etradeInvestments;
    fake.linkResult = { publicToken: "public-sandbox-etrade", finished: true, exitMessage: null };
    const service = serviceFor(db, fake);
    const started = await service.startLink(DEMO_USER_ID, "etrade");
    assert.deepEqual(fake.linkCreateRequests[0]?.products, ["investments"]);
    const completed = await service.completeLink(DEMO_USER_ID, started.sessionId);
    assert.equal(completed.status, "completed");
    if (completed.status !== "completed") throw new Error("expected completed");
    assert.equal(completed.syncOk, true);
    assert.equal(fake.calls.includes("syncTransactions"), false);
    const holdings = await db.query<{ ticker: string; marketValueUsd: number; quantity: number }>(
      'SELECT ticker, market_value_usd AS "marketValueUsd", quantity FROM advisor_holdings WHERE institution_name = $1',
      ["E*TRADE from Morgan Stanley"]
    );
    assert.equal(holdings.length, 1);
    assert.equal(holdings[0]?.ticker, "VTI");
    assert.equal(holdings[0]?.marketValueUsd, 2905);
    assert.equal(holdings[0]?.quantity, 10);
    const security = await db.query<{ provider: string; ticker: string; assetType: string }>(
      `SELECT provider, ticker, asset_type AS "assetType" FROM securities WHERE provider = 'plaid'`
    );
    assert.deepEqual(security[0], { provider: "plaid", ticker: "VTI", assetType: "etf" });
    const credentials = await db.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM provider_credentials WHERE connection_id = $1", [completed.connectionId]);
    assert.equal(credentials[0]?.count, 1);
  } finally {
    await db.close();
  }
});

test("Plaid completion rejects unexpected products and removes the new Item", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    fake.item = { ...bankItem, products: ["transactions", "transfer"] };
    fake.linkResult = { publicToken: "public-sandbox-bad", finished: true, exitMessage: null };
    const service = serviceFor(db, fake);
    const started = await service.startLink(DEMO_USER_ID, "truist");
    await expectServiceError(service.completeLink(DEMO_USER_ID, started.sessionId), "product_mismatch");
    assert.deepEqual(fake.removedAccessTokens, ["access-sandbox-token"]);
    const connections = await db.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM connections WHERE provider = 'plaid'");
    assert.equal(connections[0]?.count, 0);
    const sessions = await db.query<{ status: string }>("SELECT status FROM provider_link_sessions WHERE id = $1", [started.sessionId]);
    assert.equal(sessions[0]?.status, "failed");
  } finally {
    await db.close();
  }
});

test("Plaid pending Link results stay pending and a finished session without an Item fails", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    fake.linkResult = { publicToken: null, finished: false, exitMessage: null };
    const service = serviceFor(db, fake);
    const started = await service.startLink(DEMO_USER_ID, "truist");
    const pending = await service.completeLink(DEMO_USER_ID, started.sessionId);
    assert.equal(pending.status, "pending");
    fake.linkResult = { publicToken: null, finished: true, exitMessage: "The user exited Link." };
    await expectServiceError(service.completeLink(DEMO_USER_ID, started.sessionId), "link_failed");
    const sessions = await db.query<{ status: string; error: string | null }>("SELECT status, error FROM provider_link_sessions WHERE id = $1", [started.sessionId]);
    assert.equal(sessions[0]?.status, "failed");
    assert.equal(sessions[0]?.error, "The user exited Link.");
  } finally {
    await db.close();
  }
});

test("Plaid disconnect asks Plaid to remove the Item and deletes local data", async () => {
  const db = await openTestDb({ now: FIXED_NOW });
  try {
    const fake = new FakePlaidClient();
    fake.accounts = [checkingAccount, creditAccount];
    fake.transactionPages = [bankTransactionsPageOne, { ...bankTransactionsPageTwo, nextCursor: "cursor-2", hasMore: false }];
    fake.linkResult = { publicToken: "public-sandbox-disconnect", finished: true, exitMessage: null };
    const service = serviceFor(db, fake);
    const started = await service.startLink(DEMO_USER_ID, "truist");
    const completed = await service.completeLink(DEMO_USER_ID, started.sessionId);
    if (completed.status !== "completed") throw new Error("expected completed");
    const result = await service.disconnect(completed.connectionId, DEMO_USER_ID);
    assert.equal(result.providerRevoked, true);
    assert.deepEqual(fake.removedAccessTokens, ["access-sandbox-token"]);
    const connectionRows = await db.query("SELECT 1 FROM connections WHERE id = $1", [completed.connectionId]);
    assert.equal(connectionRows.length, 0);
    const accountRows = await db.query("SELECT 1 FROM accounts WHERE connection_id = $1", [completed.connectionId]);
    assert.equal(accountRows.length, 0);
    const credentialRows = await db.query("SELECT 1 FROM provider_credentials WHERE connection_id = $1", [completed.connectionId]);
    assert.equal(credentialRows.length, 0);
    const plaidTransactionRows = await db.query("SELECT 1 FROM transactions WHERE source = 'plaid'");
    assert.equal(plaidTransactionRows.length, 0);
    const plaidHoldingRows = await db.query("SELECT 1 FROM holdings WHERE account_id NOT IN (SELECT id FROM accounts)");
    assert.equal(plaidHoldingRows.length, 0);
  } finally {
    await db.close();
  }
});
