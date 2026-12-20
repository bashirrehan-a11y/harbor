import { createHmac } from "node:crypto";

export class SnapTradeApiError extends Error {
  readonly status: number | null;
  readonly code: string | null;

  constructor(message: string, options: { status?: number | null; code?: string | null } = {}) {
    super(message);
    this.name = "SnapTradeApiError";
    this.status = options.status ?? null;
    this.code = options.code ?? null;
  }
}

export interface SnapTradeBrokerageRecord {
  id: string;
  slug: string;
  name: string;
  displayName: string;
}

export interface SnapTradeAuthorizationRecord {
  id: string;
  name: string;
  type: string;
  disabled: boolean;
  brokerage: SnapTradeBrokerageRecord;
}

export interface SnapTradeAccountRecord {
  id: string;
  connectionId: string;
  kind: string;
  displayName: string | null;
  maskedAccountNumber: string | null;
  institutionAccountId: string | null;
  rawType: string | null;
  isPaper: boolean;
  netValueAmount: number | null;
  netValueCurrency: string | null;
}

export interface SnapTradePositionRecord {
  instrumentId: string;
  kind: string;
  symbol: string | null;
  description: string | null;
  units: number;
  price: number | null;
  costBasis: number | null;
  currency: string | null;
}

export interface SnapTradePositionsResult {
  positions: SnapTradePositionRecord[];
  asOf: string | null;
}

export interface SnapTradeBalancesRecord {
  netValueAmount: number | null;
  netValueCurrency: string | null;
  cashUsd: number | null;
  asOf: string | null;
}

export interface SnapTradeCreatePortalParams {
  customRedirect: string;
}

/**
 * Only research/read endpoints and the Connection Portal login are exposed.
 * There are deliberately no trading, order, or connection-deletion methods.
 */
export interface SnapTradeClient {
  createPortalUrl(params: SnapTradeCreatePortalParams): Promise<{ redirectUri: string }>;
  listAuthorizations(): Promise<SnapTradeAuthorizationRecord[]>;
  listAccounts(): Promise<SnapTradeAccountRecord[]>;
  listPositions(accountId: string): Promise<SnapTradePositionsResult>;
  getBalances(accountId: string): Promise<SnapTradeBalancesRecord>;
}

export interface HttpSnapTradeClientOptions {
  clientId: string;
  consumerKey: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = canonicalValue(record[key]);
    return sorted;
  }
  return value;
}

function signRequest(consumerKey: string, path: string, query: string, content: unknown): string {
  const payload = canonicalValue({ content: content ?? null, path, query });
  const message = JSON.stringify(payload);
  return createHmac("sha256", consumerKey).update(message, "utf8").digest("base64");
}

function normalizeBrokerage(raw: unknown): SnapTradeBrokerageRecord {
  const value = toRecord(raw);
  return {
    id: asString(value.id) ?? "",
    slug: asString(value.slug) ?? "",
    name: asString(value.name) ?? "",
    displayName: asString(value.display_name) ?? asString(value.name) ?? ""
  };
}

function normalizeAccount(raw: unknown): SnapTradeAccountRecord {
  const value = toRecord(raw);
  const netValue = toRecord(value.net_value);
  return {
    id: asString(value.id) ?? "",
    connectionId: asString(value.connection_id) ?? "",
    kind: asString(value.kind) ?? "other",
    displayName: asString(value.display_name),
    maskedAccountNumber: asString(value.masked_account_number),
    institutionAccountId: asString(value.institution_account_id),
    rawType: asString(value.raw_type),
    isPaper: value.is_paper === true,
    netValueAmount: asNumber(netValue.amount),
    netValueCurrency: asString(netValue.currency)
  };
}

function normalizePosition(raw: unknown): SnapTradePositionRecord {
  const value = toRecord(raw);
  const instrument = toRecord(value.instrument);
  return {
    instrumentId: asString(instrument.id) ?? "",
    kind: asString(instrument.kind) ?? "other",
    symbol: asString(instrument.symbol),
    description: asString(instrument.description),
    units: asNumber(value.units) ?? 0,
    price: asNumber(value.price),
    costBasis: asNumber(value.cost_basis),
    currency: asString(value.currency) ?? asString(instrument.currency)
  };
}

export class HttpSnapTradeClient implements SnapTradeClient {
  private readonly clientId: string;
  private readonly consumerKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;

  constructor(options: HttpSnapTradeClientOptions) {
    this.clientId = options.clientId;
    this.consumerKey = options.consumerKey;
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  private async request<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T> {
    const timestamp = Math.floor(this.now().getTime() / 1000);
    const query = "clientId=" + encodeURIComponent(this.clientId) + "&timestamp=" + timestamp;
    const content = body ?? null;
    const signature = signRequest(this.consumerKey, path, query, content);
    const canonicalBody = content ? JSON.stringify(canonicalValue(content)) : undefined;
    let response: Response;
    try {
      response = await this.fetchImpl(this.baseUrl + path + "?" + query, {
        method,
        headers: {
          "Signature": signature,
          ...(canonicalBody ? { "content-type": "application/json" } : {})
        },
        ...(canonicalBody ? { body: canonicalBody } : {}),
        signal: AbortSignal.timeout(30_000)
      });
    } catch {
      throw new SnapTradeApiError("Could not reach SnapTrade", { status: null });
    }
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = toRecord(payload);
      const code = asString(error.error) ?? asString(error.code) ?? asString(error.error_code);
      const message = asString(error.detail) ?? asString(error.message) ?? asString(error.error) ?? "SnapTrade request failed";
      throw new SnapTradeApiError(message, {
        status: response.status,
        code: code ?? (error.statusCode !== undefined ? String(error.statusCode) : null)
      });
    }
    return payload as T;
  }

  async createPortalUrl(params: SnapTradeCreatePortalParams): Promise<{ redirectUri: string }> {
    const response = await this.request<unknown>("POST", "/snapTrade/login", {
      broker: "FIDELITY",
      connectionType: "read",
      immediateRedirect: true,
      customRedirect: params.customRedirect
    });
    const redirectUri = asString(toRecord(response).redirectURI);
    if (!redirectUri) {
      throw new SnapTradeApiError("SnapTrade did not return a Connection Portal URL", { status: null });
    }
    return { redirectUri };
  }

  async listAuthorizations(): Promise<SnapTradeAuthorizationRecord[]> {
    const response = await this.request<unknown>("GET", "/authorizations");
    if (!Array.isArray(response)) return [];
    return response.map((raw) => {
      const value = toRecord(raw);
      return {
        id: asString(value.id) ?? "",
        name: asString(value.name) ?? "",
        type: asString(value.type) ?? "read",
        disabled: value.disabled === true,
        brokerage: normalizeBrokerage(value.brokerage)
      };
    });
  }

  async listAccounts(): Promise<SnapTradeAccountRecord[]> {
    const response = await this.request<{ results?: unknown[] }>("GET", "/accounts/all");
    return Array.isArray(response?.results) ? response.results.map(normalizeAccount) : [];
  }

  async listPositions(accountId: string): Promise<SnapTradePositionsResult> {
    const response = await this.request<{ results?: unknown[]; data_freshness?: unknown }>(
      "GET",
      "/accounts/" + encodeURIComponent(accountId) + "/positions/all"
    );
    return {
      positions: Array.isArray(response?.results) ? response.results.map(normalizePosition) : [],
      asOf: asString(toRecord(response?.data_freshness).as_of)
    };
  }

  async getBalances(accountId: string): Promise<SnapTradeBalancesRecord> {
    const response = await this.request<{
      net_value?: unknown;
      cash?: unknown[];
      data_freshness?: unknown;
    }>("GET", "/accounts/" + encodeURIComponent(accountId) + "/balances/v2");
    const netValue = toRecord(response?.net_value);
    let cashUsd: number | null = null;
    if (Array.isArray(response?.cash)) {
      for (const raw of response.cash) {
        const entry = toRecord(raw);
        if ((asString(entry.currency) ?? "").toUpperCase() === "USD") {
          cashUsd = asNumber(entry.amount);
          break;
        }
      }
    }
    return {
      netValueAmount: asNumber(netValue.amount),
      netValueCurrency: asString(netValue.currency),
      cashUsd,
      asOf: asString(toRecord(response?.data_freshness).as_of)
    };
  }
}
