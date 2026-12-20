import type { Db, QueryExecutor } from "../db.ts";
import { recordAudit } from "../audit.ts";
import { todayIso } from "../../core/analytics.ts";
import { SnapTradeApiError } from "./client.ts";
import type {
  SnapTradeAccountRecord,
  SnapTradeAuthorizationRecord,
  SnapTradeClient,
  SnapTradePositionRecord
} from "./client.ts";

const CONNECTION_ID = "con_snaptrade_fidelity";
const PROVIDER_CONNECTION_ID = "fidelity";
const SUPPORTED_INSTRUMENT_KINDS = new Set(["stock", "etf", "mutualfund", "bond", "cash", "preferred_stock", "adr", "cef", "other", "crypto"]);

export class SnapTradeServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "SnapTradeServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface SnapTradeStartResult {
  redirectUri: string;
}

export interface SnapTradeSyncSummary {
  accounts: number;
  holdings: number;
  skippedNonUsdAccounts: number;
  skippedPositions: number;
}

export interface SnapTradeServiceOptions {
  db: Db;
  client: SnapTradeClient;
  appUrl: string;
  now?: () => Date;
}

interface PreparedAccount {
  providerId: string;
  localId: string;
  name: string;
  officialName: string | null;
  subtype: string;
  mask: string | null;
  currency: string;
  currentCents: number | null;
  availableCents: number | null;
}

interface PreparedSecurity {
  localId: string;
  providerSecurityId: string;
  ticker: string;
  name: string;
  assetType: string;
}

interface AggregateHolding {
  accountId: string;
  securityId: string;
  quantity: number;
  priceCents: number | null;
  marketValueCents: number | null;
  costBasisCents: number | null;
  asOfDate: string;
}

function asNumberOrNull(value: number | null): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function cents(value: number | null): number | null {
  const valid = asNumberOrNull(value);
  return valid === null ? null : Math.round(valid * 100);
}

function addNullable(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return left + right;
}

function readError(error: unknown): string {
  if (error instanceof SnapTradeServiceError) return error.message;
  if (error instanceof SnapTradeApiError) {
    return error.code ? error.message + " (" + error.code + ")" : error.message;
  }
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Unknown error";
}

function normalizeSubtype(rawType: string | null): string {
  return (rawType ?? "brokerage").trim().toLowerCase().replace(/\s+/g, "_") || "brokerage";
}

function lastFour(masked: string | null): string | null {
  if (!masked) return null;
  const digits = masked.replace(/[^0-9]/g, "");
  return digits.length >= 4 ? digits.slice(-4) : masked.slice(-4) || null;
}

function assetTypeForKind(kind: string): string {
  switch (kind.toLowerCase()) {
    case "etf":
      return "etf";
    case "mutualfund":
      return "mutual_fund";
    case "bond":
      return "bond";
    case "cash":
      return "cash";
    case "stock":
    case "preferred_stock":
    case "adr":
    case "cef":
      return "equity";
    default:
      return "other";
  }
}

function instrumentAsOf(value: string | null, fallbackDate: string): string {
  if (!value) return fallbackDate;
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match?.[1] ?? fallbackDate;
}

function securityLocalId(position: SnapTradePositionRecord): string {
  if (position.instrumentId) return "sec_snaptrade_" + position.instrumentId;
  const fallback = position.symbol ?? position.description ?? "unknown";
  return "sec_snaptrade_" + position.kind + ":" + fallback;
}

export class SnapTradeService {
  private readonly db: Db;
  private readonly client: SnapTradeClient;
  private readonly appUrl: string;
  private readonly now: () => Date;
  private inFlight = false;

  constructor(options: SnapTradeServiceOptions) {
    this.db = options.db;
    this.client = options.client;
    this.appUrl = options.appUrl;
    this.now = options.now ?? (() => new Date());
  }

  async startPortal(userId: string): Promise<SnapTradeStartResult> {
    let result;
    try {
      result = await this.client.createPortalUrl({ customRedirect: this.appUrl + "/connections" });
    } catch (error) {
      throw new SnapTradeServiceError("provider_error", "SnapTrade could not start the Fidelity Connection Portal: " + readError(error), 502);
    }
    let url: URL;
    try {
      url = new URL(result.redirectUri);
    } catch {
      throw new SnapTradeServiceError("provider_error", "SnapTrade returned an invalid Connection Portal URL.", 502);
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new SnapTradeServiceError("provider_error", "SnapTrade returned a non-web Connection Portal URL.", 502);
    }
    await recordAudit(this.db, {
      userId,
      action: "connection.snaptrade.portal_started",
      targetType: "provider",
      targetId: "snaptrade",
      metadata: { broker: "FIDELITY", connectionType: "read" }
    });
    return { redirectUri: url.toString() };
  }

  private fidelityReadAuthorizations(authorizations: SnapTradeAuthorizationRecord[]): SnapTradeAuthorizationRecord[] {
    const fidelity = authorizations.filter((authorization) => {
      const slug = authorization.brokerage.slug.toUpperCase();
      const name = (authorization.brokerage.displayName || authorization.brokerage.name).toLowerCase();
      return slug === "FIDELITY" || name.includes("fidelity");
    });
    if (fidelity.length === 0) {
      throw new SnapTradeServiceError(
        "snaptrade_not_connected",
        "No Fidelity connection was found in SnapTrade. Connect Fidelity through the read-only Connection Portal first.",
        409
      );
    }
    const readOnly = fidelity.filter((authorization) => !authorization.disabled && authorization.type === "read");
    if (readOnly.length === 0) {
      throw new SnapTradeServiceError(
        "snaptrade_read_only_required",
        "Fidelity is connected in SnapTrade, but not with a read-only connection. Harbor only reads from read-type connections; reconnect Fidelity through the read-only Connection Portal.",
        409
      );
    }
    return readOnly;
  }

  async syncFidelity(): Promise<SnapTradeSyncSummary> {
    if (this.inFlight) throw new SnapTradeServiceError("sync_in_progress", "A Fidelity sync is already running.", 409);

    let authorizations: SnapTradeAuthorizationRecord[];
    try {
      authorizations = await this.client.listAuthorizations();
    } catch (error) {
      throw new SnapTradeServiceError("provider_error", "SnapTrade could not list connections: " + readError(error), 502);
    }
    const readAuthorizations = this.fidelityReadAuthorizations(authorizations);
    const readAuthorizationIds = new Set(readAuthorizations.map((authorization) => authorization.id).filter(Boolean));
    const firstBrokerage = readAuthorizations[0]?.brokerage;
    const institutionName = firstBrokerage?.displayName || firstBrokerage?.name || "Fidelity";

    this.inFlight = true;
    let leaseAcquired = false;
    try {
      await this.db.query(
        `INSERT INTO connections
           (id, institution_name, institution_id, target_key, provider, provider_connection_id, read_only, auth_method, status, products, sync_state)
         VALUES ($1, $2, $3, 'fidelity', 'snaptrade', $4, true, 'oauth', 'syncing', 'balances,positions', '{}'::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           institution_name = EXCLUDED.institution_name,
           institution_id = COALESCE(EXCLUDED.institution_id, connections.institution_id),
           target_key = 'fidelity',
           read_only = true,
           auth_method = 'oauth',
           products = 'balances,positions',
           updated_at = now()`,
        [CONNECTION_ID, institutionName, firstBrokerage?.id ?? null, PROVIDER_CONNECTION_ID]
      );
      const lease = await this.db.query<{ id: string }>(
        `UPDATE connections
            SET sync_locked_until = now() + interval '10 minutes'
          WHERE id = $1 AND (sync_locked_until IS NULL OR sync_locked_until < now())
          RETURNING id`,
        [CONNECTION_ID]
      );
      if (!lease[0]) throw new SnapTradeServiceError("sync_in_progress", "A Fidelity sync is already running.", 409);
      leaseAcquired = true;
      await this.db.query("UPDATE connections SET status = 'syncing', updated_at = now() WHERE id = $1", [CONNECTION_ID]);

      try {
        const summary = await this.performFidelitySync(readAuthorizationIds);
        await this.db.query(
          `UPDATE connections
              SET status = 'connected', last_synced_at = now(), last_sync_error = NULL, updated_at = now()
            WHERE id = $1`,
          [CONNECTION_ID]
        );
        return summary;
      } catch (error) {
        const message = readError(error).slice(0, 500);
        await this.db.query(
          "UPDATE connections SET status = 'error', last_sync_error = $2, updated_at = now() WHERE id = $1",
          [CONNECTION_ID, message]
        );
        if (error instanceof SnapTradeServiceError) throw error;
        throw new SnapTradeServiceError("sync_failed", "SnapTrade sync failed: " + message, 502);
      }
    } finally {
      if (leaseAcquired) {
        await this.db.query("UPDATE connections SET sync_locked_until = NULL WHERE id = $1", [CONNECTION_ID]).catch(() => undefined);
      }
      this.inFlight = false;
    }
  }

  private async performFidelitySync(readAuthorizationIds: Set<string>): Promise<SnapTradeSyncSummary> {
    let allAccounts: SnapTradeAccountRecord[];
    try {
      allAccounts = await this.client.listAccounts();
    } catch (error) {
      throw new SnapTradeServiceError("provider_error", "SnapTrade could not list accounts: " + readError(error), 502);
    }
    const accounts = allAccounts.filter(
      (account) => account.kind === "investment" && readAuthorizationIds.has(account.connectionId) && !account.isPaper
    );
    const today = todayIso(this.now());
    const preparedAccounts: PreparedAccount[] = [];
    const holdings = new Map<string, AggregateHolding>();
    const securities = new Map<string, PreparedSecurity>();
    let skippedNonUsdAccounts = 0;
    let skippedPositions = 0;

    for (const account of accounts) {
      let balanceAmount = account.netValueAmount;
      let currency = account.netValueCurrency;
      let availableCash: number | null = null;
      if (balanceAmount === null) {
        try {
          const balances = await this.client.getBalances(account.id);
          balanceAmount = balances.netValueAmount;
          currency = currency ?? balances.netValueCurrency;
          availableCash = balances.cashUsd;
        } catch (error) {
          throw new SnapTradeServiceError("provider_error", "SnapTrade could not fetch balances for " + (account.displayName ?? "an account") + ": " + readError(error), 502);
        }
      }
      const normalizedCurrency = (currency ?? "USD").toUpperCase();
      if (normalizedCurrency !== "USD") {
        skippedNonUsdAccounts += 1;
        continue;
      }

      let positions;
      try {
        positions = await this.client.listPositions(account.id);
      } catch (error) {
        throw new SnapTradeServiceError("provider_error", "SnapTrade could not fetch holdings for " + (account.displayName ?? "an account") + ": " + readError(error), 502);
      }

      const localAccountId = "acct_snaptrade_" + account.id;
      const accountMarketValues: number[] = [];
      for (const position of positions.positions) {
        const kind = position.kind.toLowerCase();
        if (!SUPPORTED_INSTRUMENT_KINDS.has(kind)) {
          skippedPositions += 1;
          continue;
        }
        if (position.currency && position.currency.toUpperCase() !== "USD") {
          skippedPositions += 1;
          continue;
        }
        if (!position.units || !Number.isFinite(position.units)) continue;
        const symbol = position.symbol ?? position.description ?? position.instrumentId;
        if (!symbol) {
          skippedPositions += 1;
          continue;
        }
        const securityId = securityLocalId(position);
        const priceCents = cents(position.price);
        const marketValueCents = priceCents === null ? null : Math.round(position.units * priceCents);
        const costBasisCents = cents(position.costBasis) === null ? null : Math.round(position.units * (cents(position.costBasis) as number));
        if (marketValueCents !== null) accountMarketValues.push(marketValueCents);

        if (!securities.has(securityId)) {
          securities.set(securityId, {
            localId: securityId,
            providerSecurityId: position.instrumentId || symbol,
            ticker: position.symbol ?? symbol,
            name: position.description ?? position.symbol ?? "Unknown security",
            assetType: assetTypeForKind(kind)
          });
        }
        const key = localAccountId + "|" + securityId;
        const existing = holdings.get(key);
        if (existing) {
          existing.quantity += position.units;
          existing.marketValueCents = addNullable(existing.marketValueCents, marketValueCents);
          existing.costBasisCents = addNullable(existing.costBasisCents, costBasisCents);
          if (existing.priceCents === null) existing.priceCents = priceCents;
        } else {
          holdings.set(key, {
            accountId: localAccountId,
            securityId,
            quantity: position.units,
            priceCents,
            marketValueCents,
            costBasisCents,
            asOfDate: instrumentAsOf(positions.asOf, today)
          });
        }
      }

      let currentCents = cents(balanceAmount);
      if (currentCents === null && accountMarketValues.length > 0) {
        currentCents = accountMarketValues.reduce((sum, value) => sum + value, 0);
      }
      preparedAccounts.push({
        providerId: account.id,
        localId: localAccountId,
        name: account.displayName ?? "Fidelity " + (account.rawType ?? "investment"),
        officialName: account.rawType,
        subtype: normalizeSubtype(account.rawType),
        mask: lastFour(account.maskedAccountNumber),
        currency: "USD",
        currentCents,
        availableCents: cents(availableCash)
      });
    }

    let holdingsCount = 0;
    await this.db.transaction(async (tx) => {
      for (const account of preparedAccounts) {
        await this.upsertAccount(tx, account);
        if (account.currentCents !== null) {
          await tx.query(
            `INSERT INTO balance_snapshots (account_id, snapshot_date, balance_cents)
             VALUES ($1, $2::date, $3)
             ON CONFLICT (account_id, snapshot_date) DO UPDATE SET balance_cents = EXCLUDED.balance_cents`,
            [account.localId, today, account.currentCents]
          );
        }
      }
      for (const security of securities.values()) {
        await tx.query(
          `INSERT INTO securities (id, provider, provider_security_id, ticker, name, asset_type)
           VALUES ($1, 'snaptrade', $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET
             provider = 'snaptrade',
             provider_security_id = EXCLUDED.provider_security_id,
             ticker = EXCLUDED.ticker,
             name = EXCLUDED.name,
             asset_type = EXCLUDED.asset_type`,
          [security.localId, security.providerSecurityId, security.ticker, security.name, security.assetType]
        );
      }
      // Clear holdings only for accounts present in this successful sync.
      // Accounts that disappear upstream are retained until local removal; this
      // avoids half-clearing their data and is documented as a limitation.
      for (const account of preparedAccounts) {
        await tx.query("DELETE FROM holdings WHERE account_id = $1", [account.localId]);
      }
      for (const holding of holdings.values()) {
        await tx.query(
          `INSERT INTO holdings (account_id, security_id, quantity, price_cents, market_value_cents, cost_basis_cents, as_of_date)
           VALUES ($1, $2, $3, $4, $5, $6, $7::date)
           ON CONFLICT (account_id, security_id) DO UPDATE SET
             quantity = EXCLUDED.quantity,
             price_cents = EXCLUDED.price_cents,
             market_value_cents = EXCLUDED.market_value_cents,
             cost_basis_cents = EXCLUDED.cost_basis_cents,
             as_of_date = EXCLUDED.as_of_date,
             updated_at = now()`,
          [
            holding.accountId,
            holding.securityId,
            holding.quantity,
            holding.priceCents,
            holding.marketValueCents,
            holding.costBasisCents,
            holding.asOfDate
          ]
        );
        holdingsCount += 1;
      }
    });

    return {
      accounts: preparedAccounts.length,
      holdings: holdingsCount,
      skippedNonUsdAccounts,
      skippedPositions
    };
  }

  private async upsertAccount(tx: QueryExecutor, account: PreparedAccount): Promise<void> {
    await tx.query(
      `INSERT INTO accounts
         (id, connection_id, provider_account_id, name, official_name, type, subtype, mask, currency, current_balance_cents, available_balance_cents, is_liability)
       VALUES ($1, $2, $3, $4, $5, 'investment', $6, $7, $8, COALESCE($9::bigint, 0), $10::bigint, false)
       ON CONFLICT (connection_id, provider_account_id) WHERE provider_account_id IS NOT NULL
       DO UPDATE SET
         name = EXCLUDED.name,
         official_name = EXCLUDED.official_name,
         type = 'investment',
         subtype = EXCLUDED.subtype,
         mask = EXCLUDED.mask,
         currency = EXCLUDED.currency,
         current_balance_cents = CASE WHEN $9::bigint IS NULL THEN accounts.current_balance_cents ELSE EXCLUDED.current_balance_cents END,
         available_balance_cents = CASE WHEN $10::bigint IS NULL THEN accounts.available_balance_cents ELSE EXCLUDED.available_balance_cents END,
         is_liability = false,
         updated_at = now()`,
      [
        account.localId,
        CONNECTION_ID,
        account.providerId,
        account.name,
        account.officialName,
        account.subtype,
        account.mask,
        account.currency,
        account.currentCents,
        account.availableCents
      ]
    );
  }

  async disconnectLocal(userId: string): Promise<{ removed: boolean }> {
    const rows = await this.db.query<{ id: string; status: string; locked: boolean }>(
      `SELECT id, status, (sync_locked_until IS NOT NULL AND sync_locked_until > now()) AS locked
         FROM connections WHERE id = $1 AND provider = 'snaptrade'`,
      [CONNECTION_ID]
    );
    if (!rows[0]) throw new SnapTradeServiceError("not_found", "No local Fidelity connection is stored.", 404);
    if (rows[0].locked) {
      throw new SnapTradeServiceError("sync_in_progress", "A Fidelity sync is running. Wait for it to finish before removing local data.", 409);
    }
    await this.db.query("DELETE FROM connections WHERE id = $1", [CONNECTION_ID]);
    await recordAudit(this.db, {
      userId,
      action: "connection.snaptrade.local_removed",
      targetType: "connection",
      targetId: CONNECTION_ID,
      metadata: { institutionName: "Fidelity", note: "Local copy removed; SnapTrade connection not revoked." }
    });
    return { removed: true };
  }
}
