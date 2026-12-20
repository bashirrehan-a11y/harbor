import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Check, Info, Landmark, Lock, RefreshCw, ShieldCheck, Sparkles, Trash2, TrendingUp } from "lucide-react";
import type { ConnectionsResponse, PlaidCompleteResponse, PlaidTargetView, SnapTradeSyncResponse } from "../types";
import {
  completePlaidLink,
  disconnectConnection,
  getConnections,
  removeSnapTradeLocalData,
  startPlaidLink,
  startSnapTradePortal,
  syncConnection,
  syncSnapTrade
} from "../lib/api";
import { formatRelativeTime } from "../lib/format";
import { Card, ErrorState, LoadingState, PageHeader, Pill, Spinner } from "../components/Ui";

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    plaid: "Plaid",
    snaptrade: "SnapTrade",
    manual: "Manual import",
    demo: "Synthetic demo"
  };
  return labels[provider] ?? provider;
}

function authLabel(authMethod: string): string {
  const labels: Record<string, string> = {
    oauth: "OAuth",
    manual: "Manual",
    demo: "Demo"
  };
  return labels[authMethod] ?? authMethod;
}

function productsLabel(products: string[]): string {
  const labels: Record<string, string> = {
    transactions: "Transactions",
    investments: "Investments",
    balances: "Balances",
    positions: "Holdings"
  };
  return products.map((product) => labels[product] ?? product).join(", ");
}

function ProviderCard({
  icon,
  name,
  configured,
  configuredLabel = "OAuth ready",
  policy,
  planned,
  actions,
  children
}: {
  icon: ReactNode;
  name: string;
  configured: boolean;
  configuredLabel?: string;
  policy: string;
  planned: string[];
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="provider-card">
      <div className="provider-head">
        <span className="provider-icon" aria-hidden="true">{icon}</span>
        <div>
          <h2>{name}</h2>
          <Pill tone={configured ? "positive" : "gold"}>{configured ? configuredLabel : "Setup pending"}</Pill>
        </div>
      </div>
      <p className="provider-policy">{policy}</p>
      <ul className="check-list">
        {planned.map((item) => (
          <li key={item}><Check size={15} /> {item}</li>
        ))}
      </ul>
      {actions ? <div className="provider-actions">{actions}</div> : null}
      <p className="fine-print">{children}</p>
    </Card>
  );
}

export function ConnectionsPage() {
  const queryClient = useQueryClient();
  const query = useQuery<ConnectionsResponse>({ queryKey: ["connections"], queryFn: getConnections });
  const [searchParams, setSearchParams] = useSearchParams();
  const handledSessions = useRef<Set<string>>(new Set());
  const handledSnapTradeReturns = useRef<Set<string>>(new Set());
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [busySnapTrade, setBusySnapTrade] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "warning" | "error"; text: string } | null>(null);

  async function invalidateFinancialData(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["overview"] }),
      queryClient.invalidateQueries({ queryKey: ["accounts"] }),
      queryClient.invalidateQueries({ queryKey: ["investments"] }),
      queryClient.invalidateQueries({ queryKey: ["transactions"] }),
      queryClient.invalidateQueries({ queryKey: ["connections"] }),
      queryClient.invalidateQueries({ queryKey: ["audit"] })
    ]);
  }

  function snapTradeSyncNotice(result: SnapTradeSyncResponse): { tone: "success" | "warning"; text: string } {
    const accounts = result.accounts + " account" + (result.accounts === 1 ? "" : "s");
    const holdings = result.holdings + " holding" + (result.holdings === 1 ? "" : "s");
    const text =
      "Fidelity synced via SnapTrade: " + accounts + ", " + holdings + "." +
      (result.skippedNonUsdAccounts > 0 ? " " + result.skippedNonUsdAccounts + " non-USD account(s) skipped." : "") +
      (result.skippedPositions > 0 ? " " + result.skippedPositions + " unsupported position(s) skipped." : "");
    return { tone: result.accounts > 0 ? "success" : "warning", text };
  }

  // Handle the return from Plaid Hosted Link. The public token is exchanged
  // and synced entirely server-side.
  useEffect(() => {
    const session = searchParams.get("plaid_session");
    if (!session || handledSessions.current.has(session)) return;
    handledSessions.current.add(session);
    setBusyTarget("plaid-completion");
    setActionError(null);
    setNotice(null);

    void (async () => {
      try {
        let result: PlaidCompleteResponse = await completePlaidLink(session);
        for (let attempt = 0; result.status === "pending" && attempt < 8; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          result = await completePlaidLink(session);
        }
        if (result.status === "pending") {
          setNotice({ tone: "warning", text: "Plaid is still finishing this connection. Wait a few seconds and reload this page." });
        } else if (result.syncOk === false) {
          setNotice({
            tone: "warning",
            text: (result.institutionName ?? "The institution") + " is connected, but the first sync failed: " + (result.syncError ?? "unknown error") + ". Use Sync now to retry."
          });
          await invalidateFinancialData();
        } else {
          setNotice({ tone: "success", text: (result.institutionName ?? "The institution") + " connected. Read-only data was synced." });
          await invalidateFinancialData();
        }
        const next = new URLSearchParams(searchParams);
        next.delete("plaid_session");
        setSearchParams(next, { replace: true });
      } catch (error) {
        setNotice({ tone: "error", text: error instanceof Error ? error.message : "The Plaid connection could not be completed." });
        const next = new URLSearchParams(searchParams);
        next.delete("plaid_session");
        setSearchParams(next, { replace: true });
      } finally {
        setBusyTarget(null);
      }
    })();
  }, [searchParams, setSearchParams]);

  // Handle the return from the SnapTrade Connection Portal. A SUCCESS return
  // triggers a server-side Fidelity sync; no SnapTrade credential is stored in
  // the browser.
  useEffect(() => {
    const rawStatus = searchParams.get("status");
    if (!rawStatus) return;
    const status = rawStatus.toUpperCase();
    if (status !== "SUCCESS" && status !== "ERROR" && status !== "ABANDONED") return;
    const returnKey = [status, searchParams.get("connection_id") ?? "", searchParams.get("error_code") ?? ""].join(":");
    if (handledSnapTradeReturns.current.has(returnKey)) return;
    handledSnapTradeReturns.current.add(returnKey);

    void (async () => {
      try {
        if (status === "SUCCESS") {
          setBusySnapTrade(true);
          const result = await syncSnapTrade();
          setNotice(snapTradeSyncNotice(result));
          await invalidateFinancialData();
        } else if (status === "ERROR") {
          const errorCode = searchParams.get("error_code");
          const statusCode = searchParams.get("status_code");
          setNotice({
            tone: "error",
            text: "SnapTrade did not complete the Fidelity connection" +
              (errorCode ? " (" + errorCode + (statusCode ? ", " + statusCode : "") + ")" : "") + "."
          });
        } else {
          setNotice({ tone: "warning", text: "The SnapTrade Fidelity connection flow was closed before it completed." });
        }
      } catch (error) {
        setNotice({ tone: "error", text: error instanceof Error ? error.message : "The Fidelity sync could not be completed." });
      } finally {
        setBusySnapTrade(false);
        const next = new URLSearchParams(searchParams);
        for (const param of ["status", "connection_id", "status_code", "error_code"]) next.delete(param);
        setSearchParams(next, { replace: true });
      }
    })();
  }, [searchParams, setSearchParams]);

  async function handlePlaidConnect(target: PlaidTargetView): Promise<void> {
    setBusyTarget(target.key);
    setActionError(null);
    setNotice(null);
    try {
      const started = await startPlaidLink(target.key);
      window.location.assign(started.hostedLinkUrl);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Plaid could not start a connection.");
      setBusyTarget(null);
    }
  }

  async function handleSync(connectionId: string): Promise<void> {
    setSyncingId(connectionId);
    setActionError(null);
    setNotice(null);
    try {
      const summary = await syncConnection(connectionId);
      const accounts = summary.accounts + " account" + (summary.accounts === 1 ? "" : "s");
      const transactions = summary.transactions + " transaction" + (summary.transactions === 1 ? "" : "s");
      const holdings = summary.holdings + " holding" + (summary.holdings === 1 ? "" : "s");
      setNotice({ tone: "success", text: "Sync complete: " + accounts + ", " + transactions + ", " + holdings + "." });
      await invalidateFinancialData();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The sync failed.");
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
    } finally {
      setSyncingId(null);
    }
  }

  async function handleDisconnect(connectionId: string, institutionName: string): Promise<void> {
    if (!window.confirm("Disconnect " + institutionName + "? Harbor will ask Plaid to remove the Item and delete local data for this connection.")) return;
    setDisconnectingId(connectionId);
    setActionError(null);
    setNotice(null);
    try {
      const result = await disconnectConnection(connectionId);
      setNotice({
        tone: result.providerRevoked ? "success" : "warning",
        text: result.providerRevoked
          ? institutionName + " disconnected. Plaid access was removed and local data was deleted."
          : institutionName + " was removed locally, but Plaid did not confirm revocation. Revoke Harbor in your Plaid dashboard as well."
      });
      await invalidateFinancialData();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The connection could not be disconnected.");
    } finally {
      setDisconnectingId(null);
    }
  }

  async function handleSnapTradePortal(): Promise<void> {
    setBusySnapTrade(true);
    setActionError(null);
    setNotice(null);
    try {
      const started = await startSnapTradePortal();
      window.location.assign(started.redirectUri);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "SnapTrade could not start the Fidelity connection.");
      setBusySnapTrade(false);
    }
  }

  async function handleSnapTradeSync(): Promise<void> {
    setBusySnapTrade(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await syncSnapTrade();
      setNotice(snapTradeSyncNotice(result));
      await invalidateFinancialData();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The Fidelity sync failed.");
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
    } finally {
      setBusySnapTrade(false);
    }
  }

  async function handleSnapTradeRemove(): Promise<void> {
    if (!window.confirm("Remove the local Fidelity data? This does not revoke Harbor's access at SnapTrade; revoke it in the SnapTrade dashboard if you no longer want the connection.")) return;
    setBusySnapTrade(true);
    setActionError(null);
    setNotice(null);
    try {
      await removeSnapTradeLocalData();
      setNotice({ tone: "success", text: "Local Fidelity data was removed. The SnapTrade authorization still exists; revoke it in SnapTrade if you no longer want it." });
      await invalidateFinancialData();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "The local Fidelity data could not be removed.");
    } finally {
      setBusySnapTrade(false);
    }
  }

  if (query.isLoading) {
    return (
      <>
        <PageHeader eyebrow="CONNECTIONS" title="Connected with care." subtitle="Read-only institutions. No payment initiation, no trading, no writes." />
        <LoadingState label="Loading connections" />
      </>
    );
  }

  if (query.isError || !query.data) {
    return (
      <>
        <PageHeader eyebrow="CONNECTIONS" title="Connected with care." subtitle="Read-only institutions. No payment initiation, no trading, no writes." />
        <ErrorState
          message={query.error instanceof Error ? query.error.message : "Could not load connections."}
          onRetry={() => void query.refetch()}
        />
      </>
    );
  }

  const data = query.data;
  const plaidReady = data.providerReadiness.plaidConfigured;

  const plaidActions = plaidReady ? (
    <div className="plaid-targets">
      {data.plaidTargets.map((target) => (
        <div className="plaid-target" key={target.key}>
          <div className="plaid-target-main">
            <strong>{target.label}</strong>
            <span>{target.productDescription}</span>
            {target.connected ? (
              <small>
                Connected{target.institutionName ? " · " + target.institutionName : ""}
                {target.lastSyncedAt ? " · synced " + formatRelativeTime(target.lastSyncedAt) : ""}
              </small>
            ) : null}
          </div>
          {target.connected ? (
            <Pill tone={target.connectionStatus === "error" ? "negative" : "positive"}>
              <ShieldCheck size={13} />
              {target.connectionStatus === "error" ? "Needs sync" : "Connected"}
            </Pill>
          ) : (
            <button
              className="btn btn-primary btn-small"
              type="button"
              disabled={busyTarget !== null}
              onClick={() => void handlePlaidConnect(target)}
            >
              {busyTarget === target.key ? "Opening…" : "Connect"}
            </button>
          )}
        </div>
      ))}
    </div>
  ) : (
    <p className="fine-print">Plaid linking is not configured on this server yet. Add Plaid credentials and an encryption key to the server environment to enable it; manual CSV import remains available.</p>
  );

  const snapTradeReady = data.providerReadiness.snapTradeConfigured;
  const snapTradeConnection = data.connections.find((connection) => connection.provider === "snaptrade");
  const snapTradeActions = snapTradeReady ? (
    <div className="snap-panel">
      <div className="plaid-target">
        <div className="plaid-target-main">
          <strong>Fidelity</strong>
          <span>Read-only Fidelity Access via SnapTrade. Only read-type connections are synced; trade-enabled connections are ignored.</span>
          <small>
            {snapTradeConnection
              ? "Local copy synced " + formatRelativeTime(snapTradeConnection.lastSyncedAt)
              : "No local Fidelity copy yet. Connect Fidelity, or sync if it is already linked in SnapTrade."}
          </small>
        </div>
        {snapTradeConnection ? (
          <Pill tone={snapTradeConnection.status === "error" ? "negative" : "positive"}>
            <ShieldCheck size={13} />
            {snapTradeConnection.status === "error" ? "Needs sync" : "Synced"}
          </Pill>
        ) : null}
      </div>
      <div className="snap-actions">
        <button className="btn btn-primary btn-small" type="button" disabled={busySnapTrade} onClick={() => void handleSnapTradePortal()}>
          Open Fidelity portal
        </button>
        <button className="btn btn-ghost btn-small" type="button" disabled={busySnapTrade} onClick={() => void handleSnapTradeSync()}>
          {busySnapTrade ? <Spinner size={12} /> : <RefreshCw size={13} />}
          {busySnapTrade ? "Working…" : "Sync Fidelity"}
        </button>
        {snapTradeConnection ? (
          <button className="btn btn-ghost btn-small" type="button" disabled={busySnapTrade} onClick={() => void handleSnapTradeRemove()}>
            <Trash2 size={13} />
            Remove local data
          </button>
        ) : null}
      </div>
    </div>
  ) : (
    <p className="fine-print">SnapTrade Personal is not configured on this server yet. Add SnapTrade API credentials to the server environment to enable read-only Fidelity access.</p>
  );

  const liveNote =
    plaidReady && snapTradeReady
      ? "Plaid read-only Hosted Link and SnapTrade Fidelity read-only are configured. Connect an OAuth institution or Fidelity below; credential-only institutions stay on manual CSV import."
      : plaidReady
        ? "Plaid read-only Hosted Link is configured. Connect an OAuth institution below; credential-only institutions stay on manual CSV import. SnapTrade/Fidelity linking is still pending."
        : snapTradeReady
          ? "SnapTrade Fidelity read-only is configured. Add Plaid credentials to enable OAuth linking for banks, cards, and E*TRADE; manual import remains available."
          : "This build supports synthetic demo data and manual CSV imports. Add Plaid or SnapTrade credentials to enable read-only provider linking.";

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="CONNECTIONS"
        title="Connected with care."
        subtitle="Read-only institutions. No payment initiation, no trading, no writes."
        actions={
          <Link className="btn btn-secondary" to="/accounts">
            <Sparkles size={16} />
            Manage manual accounts
          </Link>
        }
      />

      {notice ? (
        <div
          className={"inline-note " + (notice.tone === "success" ? "inline-note-success" : notice.tone === "warning" ? "inline-note-warm" : "inline-note-error")}
          role={notice.tone === "error" ? "alert" : "status"}
        >
          {notice.tone === "success" ? <Check size={16} /> : <Info size={16} />}
          <span>{notice.text}</span>
        </div>
      ) : null}
      {actionError ? (
        <div className="inline-note inline-note-error" role="alert">
          <Info size={16} />
          <span>{actionError}</span>
        </div>
      ) : null}

      <div className="inline-note">
        <Info size={16} />
        <span>{liveNote}</span>
      </div>

      <div className="grid">
        <div className="span-6">
          <ProviderCard
            icon={<Landmark size={21} />}
            name="Plaid"
            configured={plaidReady}
            policy={data.providerReadiness.plaidPolicy}
            planned={[
              "OAuth / Hosted Link only; Harbor never receives bank credentials",
              "Truist, Chase, Citi, Bank of America, and E*TRADE",
              "Transactions for banks/cards; Investments for E*TRADE",
              "No Auth, Identity, Transfer, or payment products"
            ]}
            actions={plaidActions}
          >
            If an institution only offers Plaid&apos;s credential-sharing flow, that institution stays on manual import. No exceptions without a deliberate review.
          </ProviderCard>
        </div>
        <div className="span-6">
          <ProviderCard
            icon={<TrendingUp size={21} />}
            name="SnapTrade Personal"
            configured={snapTradeReady}
            configuredLabel="Read-only ready"
            policy={data.providerReadiness.snapTradePolicy}
            planned={[
              "Fidelity only, through Fidelity Access (no password shared)",
              "Read-only holdings and balances; investment accounts only",
              "No trade scope and no trading tools in Harbor",
              "Manual import fallback for unsupported account types"
            ]}
            actions={snapTradeActions}
          >
            Fidelity data can be up to 24 hours old. The app shows sync freshness and never treats cached data as a live quote.
          </ProviderCard>
        </div>
      </div>

      <Card>
        <div className="card-head">
          <div>
            <p className="card-kicker">Current connections</p>
            <h2 className="section-title">What Harbor can see</h2>
          </div>
          <Pill tone="neutral">{data.connections.length} total</Pill>
        </div>
        {data.connections.length === 0 ? (
          <p className="muted-copy">No connections yet. Add a manual account to get started.</p>
        ) : (
          <div className="connection-list">
            {data.connections.map((connection) => (
              <div className="connection-row" key={connection.id}>
                <span className="institution-mark small" aria-hidden="true">{connection.institutionName.slice(0, 1).toUpperCase()}</span>
                <div className="connection-main">
                  <strong>{connection.institutionName}</strong>
                  <span>
                    {providerLabel(connection.provider)} · {authLabel(connection.authMethod)}
                    {connection.products.length > 0 ? " · " + productsLabel(connection.products) : ""}
                  </span>
                  {connection.lastSyncError ? <span className="connection-error">{connection.lastSyncError}</span> : null}
                </div>
                <div className="connection-stats">
                  <span>{connection.accountCount} account{connection.accountCount === 1 ? "" : "s"}</span>
                  <span>Synced {formatRelativeTime(connection.lastSyncedAt)}</span>
                </div>
                <div className="connection-side">
                  <Pill tone="positive"><ShieldCheck size={13} /> Read-only</Pill>
                  {connection.provider === "plaid" && plaidReady ? (
                    <div className="connection-actions">
                      <button
                        className="btn btn-ghost btn-small"
                        type="button"
                        disabled={syncingId !== null || disconnectingId !== null}
                        onClick={() => void handleSync(connection.id)}
                      >
                        {syncingId === connection.id ? <Spinner size={12} /> : <RefreshCw size={13} />}
                        {syncingId === connection.id ? "Syncing…" : "Sync now"}
                      </button>
                      <button
                        className="btn btn-ghost btn-small"
                        type="button"
                        disabled={syncingId !== null || disconnectingId !== null}
                        onClick={() => void handleDisconnect(connection.id, connection.institutionName)}
                      >
                        {disconnectingId === connection.id ? <Spinner size={12} /> : <Trash2 size={13} />}
                        {disconnectingId === connection.id ? "Removing…" : "Disconnect"}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid">
        <Card className="span-4">
          <span className="layer-icon"><Lock size={19} /></span>
          <h3 className="layer-title">Permission layer</h3>
          <p className="muted-copy">Provider grants are read-only. Harbor refuses credential-sharing links and never stores bank passwords.</p>
        </Card>
        <Card className="span-4">
          <span className="layer-icon"><ShieldCheck size={19} /></span>
          <h3 className="layer-title">Application layer</h3>
          <p className="muted-copy">No transfer, trade, bill-pay, or account-change endpoints exist. Connections are constrained to read-only records.</p>
        </Card>
        <Card className="span-4">
          <span className="layer-icon"><Sparkles size={19} /></span>
          <h3 className="layer-title">Advisor layer</h3>
          <p className="muted-copy">The model gets only fixed read-only tools—no provider tokens, raw SQL, browser, or shell. It cannot act on an account.</p>
        </Card>
      </div>
    </div>
  );
}
