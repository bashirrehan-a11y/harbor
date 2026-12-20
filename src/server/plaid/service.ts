import { randomBytes, randomUUID } from "node:crypto";
import type { Db, QueryExecutor } from "../db.ts";
import { recordAudit } from "../audit.ts";
import { decryptSecret, encryptSecret } from "../secrets.ts";
import { isoTimestamp } from "../sqlTime.ts";
import { todayIso } from "../../core/analytics.ts";
import { PlaidApiError } from "./client.ts";
import type {
  PlaidAccountRecord,
  PlaidApiClient,
  PlaidItemRecord,
  PlaidLinkSessionResult,
  PlaidReadProduct,
  PlaidTransactionRecord
} from "./client.ts";
import type { PlaidTarget } from "./targets.ts";
import { findPlaidTarget, PLAID_TARGETS } from "./targets.ts";
import { mapPlaidAccountType, mapPlaidCategory, mapPlaidSecurityType, toCents } from "./mapping.ts";

export class PlaidServiceError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "PlaidServiceError";
    this.code = code;
    this.status = status;
  }
}

export interface PlaidTargetStatus {
  key: string;
  label: string;
  productDescription: string;
  connected: boolean;
  connectionId: string | null;
  connectionStatus: string | null;
  institutionName: string | null;
  lastSyncedAt: string | null;
}

export interface PlaidStartResult {
  sessionId: string;
  hostedLinkUrl: string;
  institutionId: string;
  institutionName: string;
  targetKey: string;
  products: PlaidReadProduct[];
  expiresAt: string;
}

export interface PlaidCompletionResult {
  status: "completed";
  connectionId: string;
  institutionName: string;
  syncOk: boolean;
  syncError: string | null;
}

export interface PlaidPendingResult {
  status: "pending";
}

export interface PlaidSyncSummary {
  accounts: number;
  transactions: number;
  holdings: number;
  skippedNonUsdAccounts: number;
}

interface ConnectionRow {
  id: string;
  provider: string;
  institutionName: string;
  institutionId: string | null;
  targetKey: string | null;
  products: string;
  syncState: unknown;
  status: string;
}

interface LinkSessionRow {
  id: string;
  targetKey: string;
  institutionId: string;
  institutionName: string;
  products: string;
  encryptedLinkToken: string;
  status: string;
  connectionId: string | null;
  expired: boolean;
  error: string | null;
}

interface AggregateHolding {
  accountId: string;
  securityId: string;
  quantity: number;
  priceCents: number | null;
  marketValueCents: number;
  costBasisCents: number | null;
}

export interface PlaidServiceOptions {
  db: Db;
  client: PlaidApiClient;
  tokenEncryptionKey: Buffer;
  appName: string;
  appUrl: string;
  now?: () => Date;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function institutionScore(institution: { name: string }, query: string): number {
  const name = normalizeName(institution.name);
  const q = normalizeName(query);
  if (!name || !q) return 0;
  if (name === q) return 100;
  if (name.startsWith(q)) return 80;
  if (name.includes(q)) return 60;
  if (q.includes(name)) return 50;
  return 0;
}

function readableError(error: unknown): string {
  if (error instanceof PlaidServiceError) return error.message;
  if (error instanceof PlaidApiError) {
    return error.code ? error.message + " (" + error.code + ")" : error.message;
  }
  if (error instanceof Error) return error.message.slice(0, 300);
  return "Unknown error";
}

export class PlaidService {
  private readonly db: Db;
  private readonly client: PlaidApiClient;
  private readonly tokenEncryptionKey: Buffer;
  private readonly appName: string;
  private readonly appUrl: string;
  private readonly now: () => Date;
  private readonly inFlightCompletions = new Set<string>();
  private readonly inFlightSyncs = new Set<string>();

  constructor(options: PlaidServiceOptions) {
    this.db = options.db;
    this.client = options.client;
    this.tokenEncryptionKey = options.tokenEncryptionKey;
    this.appName = options.appName;
    this.appUrl = options.appUrl;
    this.now = options.now ?? (() => new Date());
  }

  async listTargetStatuses(): Promise<PlaidTargetStatus[]> {
    const rows = await this.db.query<{
      id: string;
      targetKey: string | null;
      institutionName: string;
      status: string;
      lastSyncedAt: string | null;
    }>(
      `SELECT id, target_key AS "targetKey", institution_name AS "institutionName", status,
              ${isoTimestamp("last_synced_at")} AS "lastSyncedAt"
         FROM connections
        WHERE provider = 'plaid'
        ORDER BY created_at DESC`
    );
    return PLAID_TARGETS.map((target) => {
      const match = rows.find((row) => row.targetKey === target.key);
      return {
        key: target.key,
        label: target.label,
        productDescription: target.productDescription,
        connected: Boolean(match),
        connectionId: match?.id ?? null,
        connectionStatus: match?.status ?? null,
        institutionName: match?.institutionName ?? null,
        lastSyncedAt: match?.lastSyncedAt ?? null
      };
    });
  }

  private async resolveInstitution(target: PlaidTarget): Promise<{ institution_id: string; name: string; oauth: boolean; products: string[] }> {
    let results;
    try {
      results = await this.client.searchInstitutions({
        query: target.searchQuery,
        products: target.products,
        countryCodes: ["US"]
      });
    } catch (error) {
      throw new PlaidServiceError("provider_error", "Plaid institution search failed: " + readableError(error), 502);
    }
    const eligible = results.filter(
      (institution) =>
        institution.oauth &&
        target.products.every((product) => institution.products.includes(product)) &&
        institution.institution_id !== ""
    );
    if (eligible.length === 0) {
      const anyProductMatch = results.some((institution) => target.products.every((product) => institution.products.includes(product)));
      if (anyProductMatch) {
        throw new PlaidServiceError(
          "oauth_required",
          "Plaid only offers a credential-sharing flow for " + target.label + ". Harbor does not accept that flow; use manual CSV import for this institution.",
          409
        );
      }
      throw new PlaidServiceError("institution_unavailable", "Plaid did not return an OAuth institution supporting the required read-only product for " + target.label + ".", 404);
    }
    eligible.sort((a, b) => institutionScore(b, target.searchQuery) - institutionScore(a, target.searchQuery) || a.name.localeCompare(b.name));
    const candidate = eligible[0] as (typeof eligible)[number];
    let authoritative;
    try {
      authoritative = await this.client.getInstitution(candidate.institution_id, ["US"]);
    } catch (error) {
      throw new PlaidServiceError("provider_error", "Plaid institution lookup failed: " + readableError(error), 502);
    }
    if (!authoritative.oauth) {
      throw new PlaidServiceError(
        "oauth_required",
        "Plaid reports that " + target.label + " does not support OAuth/hosted sign-in. Harbor will not collect or accept credentials for it; use manual CSV import.",
        409
      );
    }
    if (!target.products.every((product) => authoritative.products.includes(product))) {
      throw new PlaidServiceError("product_unavailable", target.label + " does not support the required read-only Plaid product.", 409);
    }
    if (!authoritative.institution_id || !authoritative.name) {
      throw new PlaidServiceError("provider_error", "Plaid returned an incomplete institution record.", 502);
    }
    return authoritative;
  }

  async startLink(userId: string, targetKey: string): Promise<PlaidStartResult> {
    const target = findPlaidTarget(targetKey);
    if (!target) throw new PlaidServiceError("invalid_target", "Unknown Plaid institution target.", 400);

    const institution = await this.resolveInstitution(target);
    const existing = await this.db.query<{ id: string }>(
      "SELECT id FROM connections WHERE provider = 'plaid' AND (institution_id = $1 OR target_key = $2) LIMIT 1",
      [institution.institution_id, target.key]
    );
    if (existing[0]) {
      throw new PlaidServiceError("already_connected", institution.name + " already has a Plaid connection in Harbor. Disconnect it before linking again.", 409);
    }

    const sessionId = "plink_" + randomBytes(24).toString("base64url");
    const completionRedirectUri = this.appUrl + "/connections?plaid_session=" + encodeURIComponent(sessionId);
    let link;
    try {
      link = await this.client.createHostedLinkToken({
        clientName: this.appName,
        language: "en",
        countryCodes: ["US"],
        products: target.products,
        clientUserId: userId,
        institutionId: institution.institution_id,
        completionRedirectUri
      });
    } catch (error) {
      throw new PlaidServiceError("provider_error", "Plaid could not start a Hosted Link session: " + readableError(error), 502);
    }
    const expiry = new Date(link.expiration);
    if (Number.isNaN(expiry.getTime())) {
      throw new PlaidServiceError("provider_error", "Plaid returned an invalid Link expiration.", 502);
    }

    const encryptedLinkToken = encryptSecret(this.tokenEncryptionKey, link.linkToken, "plaid-link:" + sessionId);
    await this.db.query("DELETE FROM provider_link_sessions WHERE expires_at < now()");
    await this.db.query(
      `INSERT INTO provider_link_sessions
         (id, user_id, provider, target_key, institution_id, institution_name, products, encrypted_link_token, hosted_link_url, status, expires_at)
       VALUES ($1, $2, 'plaid', $3, $4, $5, $6, $7, $8, 'pending', $9::timestamptz)`,
      [
        sessionId,
        userId,
        target.key,
        institution.institution_id,
        institution.name,
        target.products.join(","),
        encryptedLinkToken,
        link.hostedLinkUrl,
        expiry.toISOString()
      ]
    );
    await recordAudit(this.db, {
      userId,
      action: "connection.plaid.started",
      targetType: "institution",
      targetId: institution.institution_id,
      metadata: { targetKey: target.key, institutionName: institution.name, products: target.products }
    });

    return {
      sessionId,
      hostedLinkUrl: link.hostedLinkUrl,
      institutionId: institution.institution_id,
      institutionName: institution.name,
      targetKey: target.key,
      products: target.products,
      expiresAt: expiry.toISOString()
    };
  }

  private async findSession(userId: string, sessionId: string): Promise<LinkSessionRow | null> {
    const rows = await this.db.query<LinkSessionRow>(
      `SELECT id, target_key AS "targetKey", institution_id AS "institutionId", institution_name AS "institutionName",
              products, encrypted_link_token AS "encryptedLinkToken", status, connection_id AS "connectionId",
              (expires_at <= now()) AS expired, error
         FROM provider_link_sessions
        WHERE id = $1 AND user_id = $2`,
      [sessionId, userId]
    );
    return rows[0] ?? null;
  }

  async completeLink(userId: string, sessionId: string): Promise<PlaidCompletionResult | PlaidPendingResult> {
    if (!sessionId || sessionId.length > 200) throw new PlaidServiceError("invalid_session", "A valid Link session is required.", 400);
    if (this.inFlightCompletions.has(sessionId)) return { status: "pending" };
    this.inFlightCompletions.add(sessionId);
    try {
      const session = await this.findSession(userId, sessionId);
      if (!session) throw new PlaidServiceError("session_not_found", "That Plaid Link session is not available for this account.", 404);
      if (session.status === "completed" && session.connectionId) {
        const conn = await this.db.query<{ institutionName: string; status: string; lastSyncError: string | null }>(
          `SELECT institution_name AS "institutionName", status, last_sync_error AS "lastSyncError"
             FROM connections WHERE id = $1`,
          [session.connectionId]
        );
        return {
          status: "completed",
          connectionId: session.connectionId,
          institutionName: conn[0]?.institutionName ?? session.institutionName,
          syncOk: conn[0]?.status !== "error",
          syncError: conn[0]?.lastSyncError ?? null
        };
      }
      if (session.status === "failed") throw new PlaidServiceError("link_failed", session.error ?? "The Plaid Link session did not complete.", 400);
      if (session.expired) {
        await this.db.query("UPDATE provider_link_sessions SET status = 'expired', error = $2 WHERE id = $1", [sessionId, "Link session expired before completion."]);
        throw new PlaidServiceError("session_expired", "The Plaid Link session expired. Start a new connection.", 410);
      }

      const linkToken = decryptSecret(this.tokenEncryptionKey, session.encryptedLinkToken, "plaid-link:" + sessionId);
      let linkResult: PlaidLinkSessionResult;
      try {
        linkResult = await this.client.getLinkSession(linkToken);
      } catch (error) {
        throw new PlaidServiceError("provider_error", "Plaid could not retrieve the Link result: " + readableError(error), 502);
      }

      if (!linkResult.publicToken) {
        if (linkResult.exitMessage || linkResult.finished) {
          const message = linkResult.exitMessage ?? "Plaid Link ended without adding an account. No connection was created.";
          await this.db.query("UPDATE provider_link_sessions SET status = 'failed', error = $2 WHERE id = $1", [sessionId, message]);
          throw new PlaidServiceError("link_failed", message, 400);
        }
        return { status: "pending" };
      }

      let accessToken: string | null = null;
      try {
        const exchanged = await this.client.exchangePublicToken(linkResult.publicToken);
        accessToken = exchanged.accessToken;
        const item = await this.client.getItem(accessToken);
        this.assertItemMatchesSession(item, session);
        const connectionId = "con_plaid_" + randomUUID();
        const encryptedAccessToken = encryptSecret(this.tokenEncryptionKey, accessToken, "plaid-access-token:" + connectionId);
        const expectedProducts = session.products.split(",").filter(Boolean);

        await this.db.transaction(async (tx) => {
          await tx.query(
            `INSERT INTO connections
               (id, institution_name, institution_id, target_key, provider, provider_connection_id, read_only, auth_method, status, products, sync_state)
             VALUES ($1, $2, $3, $4, 'plaid', $5, true, 'oauth', 'syncing', $6, '{}'::jsonb)`,
            [connectionId, session.institutionName, session.institutionId, session.targetKey, item.itemId, expectedProducts.join(",")]
          );
          await tx.query(
            `INSERT INTO provider_credentials (connection_id, provider, encrypted_payload, key_version)
             VALUES ($1, 'plaid', $2, 1)`,
            [connectionId, encryptedAccessToken]
          );
          await tx.query(
            `UPDATE provider_link_sessions
                SET status = 'completed', completed_at = now(), connection_id = $2, error = NULL
              WHERE id = $1`,
            [sessionId, connectionId]
          );
          await recordAudit(tx, {
            userId,
            action: "connection.plaid.linked",
            targetType: "connection",
            targetId: connectionId,
            metadata: { institutionName: session.institutionName, itemId: item.itemId, products: expectedProducts }
          });
        });

        let syncOk = true;
        let syncError: string | null = null;
        try {
          await this.syncConnection(connectionId);
        } catch (error) {
          syncOk = false;
          syncError = readableError(error);
        }
        return { status: "completed", connectionId, institutionName: session.institutionName, syncOk, syncError };
      } catch (error) {
        if (accessToken) {
          await this.client.removeItem(accessToken).catch(() => undefined);
        }
        if (error instanceof PlaidServiceError) {
          if (error.code !== "sync_failed") {
            await this.db.query("UPDATE provider_link_sessions SET status = 'failed', error = $2 WHERE id = $1", [sessionId, error.message]).catch(() => undefined);
          }
          throw error;
        }
        const message = "Plaid connection setup failed: " + readableError(error);
        await this.db.query("UPDATE provider_link_sessions SET status = 'failed', error = $2 WHERE id = $1", [sessionId, message]).catch(() => undefined);
        throw new PlaidServiceError("provider_error", message, 502);
      }
    } finally {
      this.inFlightCompletions.delete(sessionId);
    }
  }

  private assertItemMatchesSession(item: PlaidItemRecord, session: LinkSessionRow): void {
    const expectedProducts = session.products.split(",").filter(Boolean);
    if (!item.itemId) throw new PlaidServiceError("provider_error", "Plaid returned an Item without an ID.", 502);
    if (item.institutionId !== session.institutionId) {
      throw new PlaidServiceError("institution_mismatch", "The completed Plaid Item does not match the institution that was started. The connection was not saved.", 409);
    }
    if (!expectedProducts.every((product) => item.products.includes(product))) {
      throw new PlaidServiceError("product_mismatch", "Plaid did not grant all of the required read-only products. The connection was not saved.", 409);
    }
    const unexpected = item.products.filter((product) => !expectedProducts.includes(product));
    if (unexpected.length > 0) {
      throw new PlaidServiceError("product_mismatch", "Plaid granted unexpected products (" + unexpected.join(", ") + "). The connection was not saved.", 409);
    }
  }

  private async decryptAccessToken(connectionId: string): Promise<string> {
    const rows = await this.db.query<{ encryptedPayload: string }>(
      `SELECT encrypted_payload AS "encryptedPayload" FROM provider_credentials WHERE connection_id = $1 AND provider = 'plaid'`,
      [connectionId]
    );
    if (!rows[0]) throw new PlaidServiceError("missing_credentials", "No Plaid credentials are stored for this connection.", 500);
    try {
      return decryptSecret(this.tokenEncryptionKey, rows[0].encryptedPayload, "plaid-access-token:" + connectionId);
    } catch {
      throw new PlaidServiceError("credential_error", "Plaid credentials could not be decrypted.", 500);
    }
  }

  async syncConnection(connectionId: string): Promise<PlaidSyncSummary> {
    if (this.inFlightSyncs.has(connectionId)) throw new PlaidServiceError("sync_in_progress", "A sync is already running for this connection.", 409);
    this.inFlightSyncs.add(connectionId);
    let leaseAcquired = false;
    try {
      const connection = await this.loadConnection(connectionId);
      if (!connection) throw new PlaidServiceError("not_found", "Connection not found.", 404);
      if (connection.provider !== "plaid") throw new PlaidServiceError("unsupported_connection", "Only Plaid connections can be synced.", 400);
      // Cross-process lease: the API and sync worker share one database in
      // production. A crashed process releases the lease by expiry.
      const lease = await this.db.query<{ id: string }>(
        `UPDATE connections
            SET sync_locked_until = now() + interval '10 minutes'
          WHERE id = $1 AND provider = 'plaid'
            AND (sync_locked_until IS NULL OR sync_locked_until < now())
          RETURNING id`,
        [connectionId]
      );
      if (!lease[0]) throw new PlaidServiceError("sync_in_progress", "A sync is already running for this connection.", 409);
      leaseAcquired = true;
      const accessToken = await this.decryptAccessToken(connectionId);
      await this.db.query("UPDATE connections SET status = 'syncing', updated_at = now() WHERE id = $1", [connectionId]);

      try {
        const summary = await this.performSync(connection, accessToken);
        await this.db.query(
          `UPDATE connections
              SET status = 'connected', last_synced_at = now(), last_sync_error = NULL, updated_at = now()
            WHERE id = $1`,
          [connectionId]
        );
        return summary;
      } catch (error) {
        const message = readableError(error).slice(0, 500);
        await this.db.query(
          "UPDATE connections SET status = 'error', last_sync_error = $2, updated_at = now() WHERE id = $1",
          [connectionId, message]
        );
        throw new PlaidServiceError("sync_failed", "Plaid sync failed: " + message, 502);
      }
    } finally {
      if (leaseAcquired) {
        await this.db.query("UPDATE connections SET sync_locked_until = NULL WHERE id = $1", [connectionId]).catch(() => undefined);
      }
      this.inFlightSyncs.delete(connectionId);
    }
  }

  private async loadConnection(connectionId: string): Promise<ConnectionRow | null> {
    const rows = await this.db.query<ConnectionRow>(
      `SELECT id, provider, institution_name AS "institutionName", institution_id AS "institutionId",
              target_key AS "targetKey", products, sync_state AS "syncState", status
         FROM connections WHERE id = $1`,
      [connectionId]
    );
    return rows[0] ?? null;
  }

  private async performSync(connection: ConnectionRow, accessToken: string): Promise<PlaidSyncSummary> {
    let accounts: PlaidAccountRecord[];
    try {
      accounts = await this.client.getAccounts(accessToken);
    } catch (error) {
      throw new PlaidServiceError("provider_error", readableError(error), 502);
    }
    if (accounts.length === 0) throw new PlaidServiceError("provider_error", "Plaid returned no accounts for this connection.", 502);

    const products = connection.products.split(",").filter(Boolean);
    const accountMap = new Map<string, string>();
    const syncState = asRecord(connection.syncState);
    let skippedNonUsdAccounts = 0;
    const snapshotDate = todayIso(this.now());

    await this.db.transaction(async (tx) => {
      for (const account of accounts) {
        const currency = account.isoCurrencyCode ?? account.unofficialCurrencyCode ?? "USD";
        if (currency.toUpperCase() !== "USD") {
          skippedNonUsdAccounts += 1;
          continue;
        }
        if (!account.accountId) continue;
        const mapped = mapPlaidAccountType(account.type, account.subtype);
        const localId = "acct_plaid_" + account.accountId;
        const currentCents = toCents(account.current);
        const availableCents = toCents(account.available);
        const upserted = await tx.query<{ id: string }>(
          `INSERT INTO accounts
             (id, connection_id, provider_account_id, name, official_name, type, subtype, mask, currency, current_balance_cents, available_balance_cents, is_liability)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::bigint, 0), $11::bigint, $12)
           ON CONFLICT (connection_id, provider_account_id) WHERE provider_account_id IS NOT NULL
           DO UPDATE SET
             name = EXCLUDED.name,
             official_name = EXCLUDED.official_name,
             type = EXCLUDED.type,
             subtype = EXCLUDED.subtype,
             mask = EXCLUDED.mask,
             currency = EXCLUDED.currency,
             current_balance_cents = CASE WHEN $10::bigint IS NULL THEN accounts.current_balance_cents ELSE EXCLUDED.current_balance_cents END,
             available_balance_cents = CASE WHEN $11::bigint IS NULL THEN accounts.available_balance_cents ELSE EXCLUDED.available_balance_cents END,
             is_liability = EXCLUDED.is_liability,
             updated_at = now()
           RETURNING id`,
          [
            localId,
            connection.id,
            account.accountId,
            account.name,
            account.officialName,
            mapped.type,
            mapped.subtype,
            account.mask,
            currency.toUpperCase(),
            currentCents,
            availableCents,
            mapped.isLiability
          ]
        );
        const localAccountId = upserted[0]?.id ?? localId;
        accountMap.set(account.accountId, localAccountId);
        if (currentCents !== null) {
          await tx.query(
            `INSERT INTO balance_snapshots (account_id, snapshot_date, balance_cents)
             VALUES ($1, $2::date, $3)
             ON CONFLICT (account_id, snapshot_date) DO UPDATE SET balance_cents = EXCLUDED.balance_cents`,
            [localAccountId, snapshotDate, currentCents]
          );
        }
      }
    });

    let transactionsProcessed = 0;
    if (products.includes("transactions")) {
      transactionsProcessed = await this.syncTransactions(connection, accessToken, accountMap, syncState);
    }
    let holdingsCount = 0;
    if (products.includes("investments")) {
      holdingsCount = await this.syncInvestments(connection, accessToken, accountMap);
    }

    await this.db.query(
      "UPDATE connections SET sync_state = $2::jsonb WHERE id = $1",
      [connection.id, JSON.stringify(syncState)]
    );

    return {
      accounts: accountMap.size,
      transactions: transactionsProcessed,
      holdings: holdingsCount,
      skippedNonUsdAccounts
    };
  }

  private async upsertTransactions(tx: QueryExecutor, accountMap: Map<string, string>, transactions: PlaidTransactionRecord[]): Promise<number> {
    let count = 0;
    for (const txRecord of transactions) {
      const localAccountId = accountMap.get(txRecord.accountId);
      if (!localAccountId) continue;
      if (txRecord.isoCurrencyCode && txRecord.isoCurrencyCode.toUpperCase() !== "USD") continue;
      if (!txRecord.transactionId || !txRecord.date) continue;
      const category = mapPlaidCategory(txRecord.primaryCategory, txRecord.detailedCategory);
      const amountCents = -Math.round(txRecord.amount * 100);
      await tx.query(
        `INSERT INTO transactions
           (id, account_id, provider_transaction_id, date, authorized_date, name, merchant_name, amount_cents, category, pending, source)
         VALUES ($1, $2, $3, $4::date, $5::date, $6, $7, $8, $9, $10, 'plaid')
         ON CONFLICT (id) DO UPDATE SET
           account_id = EXCLUDED.account_id,
           provider_transaction_id = EXCLUDED.provider_transaction_id,
           date = EXCLUDED.date,
           authorized_date = EXCLUDED.authorized_date,
           name = EXCLUDED.name,
           merchant_name = EXCLUDED.merchant_name,
           amount_cents = EXCLUDED.amount_cents,
           category = EXCLUDED.category,
           pending = EXCLUDED.pending`,
        [
          "txn_plaid_" + txRecord.transactionId,
          localAccountId,
          txRecord.transactionId,
          txRecord.date,
          txRecord.authorizedDate,
          txRecord.name,
          txRecord.merchantName,
          amountCents,
          category,
          txRecord.pending
        ]
      );
      count += 1;
    }
    return count;
  }

  private async syncTransactions(
    connection: ConnectionRow,
    accessToken: string,
    accountMap: Map<string, string>,
    syncState: Record<string, unknown>
  ): Promise<number> {
    let cursor: string | undefined = typeof syncState.transactionsCursor === "string" ? syncState.transactionsCursor : undefined;
    let hasMore = true;
    let pages = 0;
    let total = 0;
    while (hasMore && pages < 50) {
      let page;
      try {
        page = await this.client.syncTransactions(accessToken, cursor);
      } catch (error) {
        throw new PlaidServiceError("provider_error", readableError(error), 502);
      }
      await this.db.transaction(async (tx) => {
        total += await this.upsertTransactions(tx, accountMap, page.added);
        total += await this.upsertTransactions(tx, accountMap, page.modified);
        for (const removedId of page.removedTransactionIds) {
          await tx.query("DELETE FROM transactions WHERE id = $1", ["txn_plaid_" + removedId]);
        }
      });
      if (page.nextCursor) syncState.transactionsCursor = page.nextCursor;
      cursor = page.nextCursor || cursor;
      hasMore = page.hasMore;
      pages += 1;
    }
    return total;
  }

  private async syncInvestments(connection: ConnectionRow, accessToken: string, accountMap: Map<string, string>): Promise<number> {
    let investments;
    try {
      investments = await this.client.getInvestments(accessToken);
    } catch (error) {
      throw new PlaidServiceError("provider_error", readableError(error), 502);
    }
    const securitiesById = new Map<string, { localId: string; assetType: string }>();
    const aggregated = new Map<string, AggregateHolding>();
    const today = todayIso(this.now());

    for (const security of investments.securities) {
      if (!security.securityId) continue;
      securitiesById.set(security.securityId, {
        localId: "sec_plaid_" + security.securityId,
        assetType: mapPlaidSecurityType(security.type)
      });
    }
    for (const holding of investments.holdings) {
      const localAccountId = accountMap.get(holding.accountId);
      const securityInfo = securitiesById.get(holding.securityId);
      if (!localAccountId || !securityInfo) continue;
      const key = localAccountId + "|" + securityInfo.localId;
      const priceCents = toCents(holding.institutionPrice);
      const marketValueCents =
        toCents(holding.institutionValue) ??
        (priceCents !== null ? Math.round(holding.quantity * priceCents) : 0);
      const costBasisCents = toCents(holding.costBasis);
      const existing = aggregated.get(key);
      if (existing) {
        existing.quantity += holding.quantity;
        existing.marketValueCents += marketValueCents;
        if (costBasisCents !== null) existing.costBasisCents = (existing.costBasisCents ?? 0) + costBasisCents;
        if (existing.priceCents === null) existing.priceCents = priceCents;
      } else {
        aggregated.set(key, {
          accountId: localAccountId,
          securityId: securityInfo.localId,
          quantity: holding.quantity,
          priceCents,
          marketValueCents,
          costBasisCents
        });
      }
    }

    let inserted = 0;
    await this.db.transaction(async (tx) => {
      for (const security of investments.securities) {
        if (!security.securityId) continue;
        const local = securitiesById.get(security.securityId);
        if (!local) continue;
        await tx.query(
          `INSERT INTO securities (id, provider, provider_security_id, ticker, name, asset_type)
           VALUES ($1, 'plaid', $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET
             provider = 'plaid',
             provider_security_id = EXCLUDED.provider_security_id,
             ticker = EXCLUDED.ticker,
             name = EXCLUDED.name,
             asset_type = EXCLUDED.asset_type`,
          [local.localId, security.securityId, security.tickerSymbol, security.name ?? security.tickerSymbol ?? "Unknown security", local.assetType]
        );
      }
      // Clear holdings only for accounts returned by this sync. Accounts that
      // disappear upstream are retained (with their history) until an explicit
      // disconnect; this is documented as a current limitation.
      for (const accountId of accountMap.values()) {
        await tx.query("DELETE FROM holdings WHERE account_id = $1", [accountId]);
      }
      for (const holding of aggregated.values()) {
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
          [holding.accountId, holding.securityId, holding.quantity, holding.priceCents, holding.marketValueCents, holding.costBasisCents, today]
        );
        inserted += 1;
      }
    });
    return inserted;
  }

  async disconnect(connectionId: string, userId: string): Promise<{ providerRevoked: boolean }> {
    const connection = await this.loadConnection(connectionId);
    if (!connection) throw new PlaidServiceError("not_found", "Connection not found.", 404);
    if (connection.provider !== "plaid") throw new PlaidServiceError("unsupported_connection", "Only Plaid connections can be disconnected here.", 400);
    let providerRevoked = false;
    try {
      const token = await this.decryptAccessToken(connectionId);
      await this.client.removeItem(token);
      providerRevoked = true;
    } catch {
      providerRevoked = false;
    }
    await this.db.query("DELETE FROM connections WHERE id = $1", [connectionId]);
    await recordAudit(this.db, {
      userId,
      action: "connection.plaid.disconnected",
      targetType: "connection",
      targetId: connectionId,
      metadata: { institutionName: connection.institutionName, providerRevoked }
    });
    return { providerRevoked };
  }
}
