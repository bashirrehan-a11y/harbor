import type { Plaid } from "plaid";

export type PlaidReadProduct = "transactions" | "investments";

export class PlaidApiError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly type: string | null;
  readonly requestId: string | null;

  constructor(message: string, options: { status?: number | null; code?: string | null; type?: string | null; requestId?: string | null } = {}) {
    super(message);
    this.name = "PlaidApiError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.type = options.type ?? null;
    this.requestId = options.requestId ?? null;
  }
}

export interface PlaidSearchParams {
  query: string;
  products: PlaidReadProduct[];
  countryCodes: string[];
}

export interface PlaidInstitutionRecord {
  institution_id: string;
  name: string;
  oauth: boolean;
  products: string[];
  country_codes: string[];
}

export interface PlaidCreateLinkParams {
  clientName: string;
  language: string;
  countryCodes: string[];
  products: PlaidReadProduct[];
  clientUserId: string;
  institutionId: string;
  completionRedirectUri: string;
}

export interface PlaidLinkCreateResult {
  linkToken: string;
  hostedLinkUrl: string;
  expiration: string;
}

export interface PlaidLinkSessionResult {
  publicToken: string | null;
  finished: boolean;
  exitMessage: string | null;
}

export interface PlaidItemRecord {
  itemId: string;
  institutionId: string | null;
  institutionName: string | null;
  products: string[];
  availableProducts: string[];
  billedProducts: string[];
}

export interface PlaidAccountRecord {
  accountId: string;
  name: string;
  officialName: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  current: number | null;
  available: number | null;
  isoCurrencyCode: string | null;
  unofficialCurrencyCode: string | null;
}

export interface PlaidTransactionRecord {
  transactionId: string;
  accountId: string;
  amount: number;
  date: string;
  authorizedDate: string | null;
  name: string;
  merchantName: string | null;
  pending: boolean;
  primaryCategory: string | null;
  detailedCategory: string | null;
  isoCurrencyCode: string | null;
}

export interface PlaidTransactionsSyncResult {
  added: PlaidTransactionRecord[];
  modified: PlaidTransactionRecord[];
  removedTransactionIds: string[];
  nextCursor: string;
  hasMore: boolean;
}

export interface PlaidSecurityRecord {
  securityId: string;
  tickerSymbol: string | null;
  name: string | null;
  type: string | null;
  closePrice: number | null;
  isoCurrencyCode: string | null;
}

export interface PlaidHoldingRecord {
  accountId: string;
  securityId: string;
  quantity: number;
  institutionPrice: number | null;
  institutionValue: number | null;
  costBasis: number | null;
  isoCurrencyCode: string | null;
}

export interface PlaidInvestmentsResult {
  holdings: PlaidHoldingRecord[];
  securities: PlaidSecurityRecord[];
}

export interface PlaidApiClient {
  searchInstitutions(params: PlaidSearchParams): Promise<PlaidInstitutionRecord[]>;
  getInstitution(institutionId: string, countryCodes: string[]): Promise<PlaidInstitutionRecord>;
  createHostedLinkToken(params: PlaidCreateLinkParams): Promise<PlaidLinkCreateResult>;
  getLinkSession(linkToken: string): Promise<PlaidLinkSessionResult>;
  exchangePublicToken(publicToken: string): Promise<{ accessToken: string; itemId: string }>;
  getItem(accessToken: string): Promise<PlaidItemRecord>;
  removeItem(accessToken: string): Promise<void>;
  getAccounts(accessToken: string): Promise<PlaidAccountRecord[]>;
  syncTransactions(accessToken: string, cursor?: string): Promise<PlaidTransactionsSyncResult>;
  getInvestments(accessToken: string): Promise<PlaidInvestmentsResult>;
}

export interface HttpPlaidClientOptions {
  clientId: string;
  secret: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function normalizeInstitution(raw: unknown): PlaidInstitutionRecord {
  const value = toRecord(raw);
  return {
    institution_id: asString(value.institution_id) ?? "",
    name: asString(value.name) ?? "",
    oauth: value.oauth === true,
    products: Array.isArray(value.products) ? value.products.filter((item): item is string => typeof item === "string") : [],
    country_codes: Array.isArray(value.country_codes) ? value.country_codes.filter((item): item is string => typeof item === "string") : []
  };
}

function normalizeAccount(raw: unknown): PlaidAccountRecord {
  const value = toRecord(raw);
  const balances = toRecord(value.balances);
  return {
    accountId: asString(value.account_id) ?? "",
    name: asString(value.name) ?? "Account",
    officialName: asString(value.official_name),
    mask: asString(value.mask),
    type: asString(value.type) ?? "other",
    subtype: asString(value.subtype),
    current: typeof balances.current === "number" ? balances.current : null,
    available: typeof balances.available === "number" ? balances.available : null,
    isoCurrencyCode: asString(balances.iso_currency_code),
    unofficialCurrencyCode: asString(balances.unofficial_currency_code)
  };
}

function normalizeTransaction(raw: unknown): PlaidTransactionRecord {
  const value = toRecord(raw);
  const pfc = toRecord(value.personal_finance_category);
  const name = asString(value.name) ?? asString(value.merchant_name) ?? "Transaction";
  return {
    transactionId: asString(value.transaction_id) ?? "",
    accountId: asString(value.account_id) ?? "",
    amount: typeof value.amount === "number" ? value.amount : 0,
    date: asString(value.date) ?? "",
    authorizedDate: asString(value.authorized_date),
    name,
    merchantName: asString(value.merchant_name),
    pending: value.pending === true,
    primaryCategory: asString(pfc.primary),
    detailedCategory: asString(pfc.detailed),
    isoCurrencyCode: asString(value.iso_currency_code)
  };
}

function normalizeSecurity(raw: unknown): PlaidSecurityRecord {
  const value = toRecord(raw);
  return {
    securityId: asString(value.security_id) ?? "",
    tickerSymbol: asString(value.ticker_symbol),
    name: asString(value.name),
    type: asString(value.type),
    closePrice: typeof value.close_price === "number" ? value.close_price : null,
    isoCurrencyCode: asString(value.iso_currency_code)
  };
}

function normalizeHolding(raw: unknown): PlaidHoldingRecord {
  const value = toRecord(raw);
  return {
    accountId: asString(value.account_id) ?? "",
    securityId: asString(value.security_id) ?? "",
    quantity: typeof value.quantity === "number" ? value.quantity : 0,
    institutionPrice: typeof value.institution_price === "number" ? value.institution_price : null,
    institutionValue: typeof value.institution_value === "number" ? value.institution_value : null,
    costBasis: typeof value.cost_basis === "number" ? value.cost_basis : null,
    isoCurrencyCode: asString(value.iso_currency_code)
  };
}

function normalizeLinkSession(payload: unknown): PlaidLinkSessionResult {
  const value = toRecord(payload);
  const sessions = Array.isArray(value.link_sessions) ? value.link_sessions : [];
  let publicToken: string | null = null;
  let finished = false;
  let exitMessage: string | null = null;

  for (const raw of sessions) {
    const session = toRecord(raw);
    const finishedAt = asString(session.finished_at);
    if (finishedAt) finished = true;
    const legacy = toRecord(session.on_success);
    const legacyToken = asString(legacy.public_token);
    const results = toRecord(session.results);
    const itemAdds = Array.isArray(results.item_add_results) ? results.item_add_results : [];
    for (const itemAdd of itemAdds) {
      const candidate = asString(toRecord(itemAdd).public_token);
      if (candidate) publicToken = candidate;
    }
    if (legacyToken) publicToken = legacyToken;
    const exit = toRecord(session.exit ?? session.on_exit);
    const message = asString(exit.error_message) ?? asString(exit.display_message) ?? asString(exit.exit_type);
    if (message) exitMessage = message;
  }

  return { publicToken, finished, exitMessage };
}

export class HttpPlaidClient implements PlaidApiClient {
  private readonly clientId: string;
  private readonly secret: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HttpPlaidClientOptions) {
    this.clientId = options.clientId;
    this.secret = options.secret;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async post<T>(path: string, body: Record<string, unknown>): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl + path, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "PLAID-CLIENT-ID": this.clientId,
          "PLAID-SECRET": this.secret,
          "Plaid-Version": "2020-09-14"
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000)
      });
    } catch {
      throw new PlaidApiError("Could not reach Plaid", { status: null });
    }
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = toRecord(payload);
      const code = asString(error.error_code);
      const message = asString(error.error_message) ?? asString(error.display_message) ?? "Plaid request failed";
      throw new PlaidApiError(message, {
        status: response.status,
        code,
        type: asString(error.error_type),
        requestId: asString(error.request_id)
      });
    }
    return payload as T;
  }

  async searchInstitutions(params: PlaidSearchParams): Promise<PlaidInstitutionRecord[]> {
    const body: Plaid.InstitutionsSearchRequest = {
      query: params.query,
      products: params.products as Plaid.Products[],
      country_codes: params.countryCodes as Plaid.CountryCode[]
    };
    const result = await this.post<{ institutions?: unknown[] }>("/institutions/search", body as unknown as Record<string, unknown>);
    return Array.isArray(result.institutions) ? result.institutions.map(normalizeInstitution) : [];
  }

  async getInstitution(institutionId: string, countryCodes: string[]): Promise<PlaidInstitutionRecord> {
    const body: Plaid.InstitutionsGetByIdRequest = {
      institution_id: institutionId,
      country_codes: countryCodes as Plaid.CountryCode[]
    };
    const result = await this.post<{ institution?: unknown }>("/institutions/get_by_id", body as unknown as Record<string, unknown>);
    return normalizeInstitution(result.institution);
  }

  async createHostedLinkToken(params: PlaidCreateLinkParams): Promise<PlaidLinkCreateResult> {
    const body: Plaid.LinkTokenCreateRequest = {
      client_name: params.clientName,
      language: params.language,
      country_codes: params.countryCodes as Plaid.CountryCode[],
      products: params.products as Plaid.Products[],
      user: { client_user_id: params.clientUserId },
      institution_id: params.institutionId,
      hosted_link: { completion_redirect_uri: params.completionRedirectUri }
    };
    const result = await this.post<{ link_token?: unknown; hosted_link_url?: unknown; expiration?: unknown }>("/link/token/create", body as unknown as Record<string, unknown>);
    const linkToken = asString(result.link_token);
    const hostedLinkUrl = asString(result.hosted_link_url);
    const expiration = asString(result.expiration);
    if (!linkToken || !hostedLinkUrl || !expiration) throw new PlaidApiError("Plaid returned an incomplete Hosted Link session", { status: null });
    return { linkToken, hostedLinkUrl, expiration };
  }

  async getLinkSession(linkToken: string): Promise<PlaidLinkSessionResult> {
    const body: Plaid.LinkTokenGetRequest = { link_token: linkToken };
    const result = await this.post<unknown>("/link/token/get", body as unknown as Record<string, unknown>);
    return normalizeLinkSession(result);
  }

  async exchangePublicToken(publicToken: string): Promise<{ accessToken: string; itemId: string }> {
    const body: Plaid.ItemPublicTokenExchangeRequest = { public_token: publicToken };
    const result = await this.post<{ access_token?: unknown; item_id?: unknown }>("/item/public_token/exchange", body as unknown as Record<string, unknown>);
    const accessToken = asString(result.access_token);
    const itemId = asString(result.item_id);
    if (!accessToken || !itemId) throw new PlaidApiError("Plaid did not return an access token", { status: null });
    return { accessToken, itemId };
  }

  async getItem(accessToken: string): Promise<PlaidItemRecord> {
    const body: Plaid.ItemGetRequest = { access_token: accessToken };
    const result = await this.post<{ item?: Record<string, unknown> }>("/item/get", body as unknown as Record<string, unknown>);
    const item = toRecord(result.item);
    return {
      itemId: asString(item.item_id) ?? "",
      institutionId: asString(item.institution_id),
      institutionName: asString(item.institution_name),
      products: Array.isArray(item.products) ? item.products.map(String) : [],
      availableProducts: Array.isArray(item.available_products) ? item.available_products.map(String) : [],
      billedProducts: Array.isArray(item.billed_products) ? item.billed_products.map(String) : []
    };
  }

  async removeItem(accessToken: string): Promise<void> {
    const body: Plaid.ItemRemoveRequest = { access_token: accessToken };
    await this.post<unknown>("/item/remove", body as unknown as Record<string, unknown>);
  }

  async getAccounts(accessToken: string): Promise<PlaidAccountRecord[]> {
    const body: Plaid.AccountsGetRequest = { access_token: accessToken };
    const result = await this.post<{ accounts?: unknown[] }>("/accounts/get", body as unknown as Record<string, unknown>);
    return Array.isArray(result.accounts) ? result.accounts.map(normalizeAccount) : [];
  }

  async syncTransactions(accessToken: string, cursor?: string): Promise<PlaidTransactionsSyncResult> {
    const body: Plaid.TransactionsSyncRequest = { access_token: accessToken, count: 500 };
    if (cursor) body.cursor = cursor;
    const result = await this.post<{
      added?: unknown[];
      modified?: unknown[];
      removed?: unknown[];
      next_cursor?: unknown;
      has_more?: unknown;
    }>("/transactions/sync", body as unknown as Record<string, unknown>);
    const removed = Array.isArray(result.removed)
      ? result.removed.map((entry) => asString(toRecord(entry).transaction_id) ?? "").filter(Boolean)
      : [];
    return {
      added: Array.isArray(result.added) ? result.added.map(normalizeTransaction) : [],
      modified: Array.isArray(result.modified) ? result.modified.map(normalizeTransaction) : [],
      removedTransactionIds: removed,
      nextCursor: asString(result.next_cursor) ?? cursor ?? "",
      hasMore: result.has_more === true
    };
  }

  async getInvestments(accessToken: string): Promise<PlaidInvestmentsResult> {
    const body: Plaid.InvestmentsHoldingsGetRequest = { access_token: accessToken };
    const result = await this.post<{ holdings?: unknown[]; securities?: unknown[] }>(
      "/investments/holdings/get",
      body as unknown as Record<string, unknown>
    );
    return {
      holdings: Array.isArray(result.holdings) ? result.holdings.map(normalizeHolding) : [],
      securities: Array.isArray(result.securities) ? result.securities.map(normalizeSecurity) : []
    };
  }
}
