import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, CircleAlert, Lock, Server, ShieldCheck, Sparkles } from "lucide-react";
import type { AdvisorStatusResponse, AuditEventView, AuditResponse } from "../types";
import { api, getAdvisorStatus, revokeAdvisorConsent } from "../lib/api";
import { formatDateTime, formatRelativeTime } from "../lib/format";
import { Card, ErrorState, LoadingState, PageHeader, Pill, Spinner } from "../components/Ui";

const ACTION_LABELS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.logout": "Signed out",
  "auth.denied": "Sign-in denied",
  "demo.seeded": "Demo data seeded",
  "account.manual.created": "Manual account added",
  "transactions.imported": "Transactions imported",
  "advisor.run": "Advisor answer delivered",
  "advisor.error": "Advisor run failed",
  "advisor.consent.granted": "LLM data sharing allowed",
  "advisor.consent.revoked": "LLM data sharing revoked",
  "advisor.cleared": "Conversation cleared"
};

function auditLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

function auditDetail(event: AuditEventView): string {
  const meta = event.metadata;
  switch (event.action) {
    case "advisor.run": {
      const tools = Array.isArray(meta.toolCalls) ? meta.toolCalls.map(String) : [];
      const provider = typeof meta.provider === "string" ? meta.provider : "";
      return [provider, tools.length > 0 ? tools.join(", ") : "no data lookup"].filter(Boolean).join(" · ");
    }
    case "advisor.consent.granted":
    case "advisor.consent.revoked":
      return [typeof meta.provider === "string" ? meta.provider : "", typeof meta.model === "string" ? meta.model : ""].filter(Boolean).join(" · ");
    case "transactions.imported":
      return [meta.imported !== undefined ? meta.imported + " imported" : "", meta.skipped !== undefined ? meta.skipped + " skipped" : ""].filter(Boolean).join(" · ");
    case "account.manual.created":
      return [typeof meta.institutionName === "string" ? meta.institutionName : "", typeof meta.name === "string" ? meta.name : ""].filter(Boolean).join(" · ");
    case "demo.seeded":
      return typeof meta.accounts === "number" ? meta.accounts + " synthetic accounts" : "";
    case "advisor.error":
      return typeof meta.provider === "string" ? meta.provider : "";
    default:
      return "";
  }
}

function auditTone(action: string): "positive" | "negative" | "gold" | "neutral" {
  if (action === "advisor.error" || action === "auth.denied") return "negative";
  if (action.startsWith("auth.")) return "neutral";
  if (action.startsWith("advisor.")) return "positive";
  return "gold";
}

export function PrivacyPage() {
  const queryClient = useQueryClient();
  const statusQuery = useQuery<AdvisorStatusResponse>({ queryKey: ["advisor-status"], queryFn: getAdvisorStatus });
  const auditQuery = useQuery<AuditResponse>({ queryKey: ["audit"], queryFn: () => api<AuditResponse>("/audit?limit=50") });
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string | null>(null);

  async function revokeConsent(): Promise<void> {
    if (!window.confirm("Revoke LLM data-sharing consent? The live advisor will ask again before its next message.")) return;
    setRevoking(true);
    setRevokeError(null);
    try {
      await revokeAdvisorConsent();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["advisor-status"] }),
        queryClient.invalidateQueries({ queryKey: ["audit"] })
      ]);
    } catch (error) {
      setRevokeError(error instanceof Error ? error.message : "Could not revoke consent.");
    } finally {
      setRevoking(false);
    }
  }

  if (statusQuery.isLoading || auditQuery.isLoading) {
    return (
      <>
        <PageHeader eyebrow="PRIVACY & AUDIT" title="Your data, your rules." subtitle="What Harbor knows, what it sends, and what it can never do." />
        <LoadingState label="Loading privacy details" />
      </>
    );
  }

  if (statusQuery.isError || auditQuery.isError || !statusQuery.data || !auditQuery.data) {
    const message =
      statusQuery.error instanceof Error
        ? statusQuery.error.message
        : auditQuery.error instanceof Error
          ? auditQuery.error.message
          : "Could not load privacy details.";
    return (
      <>
        <PageHeader eyebrow="PRIVACY & AUDIT" title="Your data, your rules." subtitle="What Harbor knows, what it sends, and what it can never do." />
        <ErrorState
          message={message}
          onRetry={() => { void statusQuery.refetch(); void auditQuery.refetch(); }}
        />
      </>
    );
  }

  const status = statusQuery.data;
  const events = auditQuery.data.events;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="PRIVACY & AUDIT"
        title="Your data, your rules."
        subtitle="What Harbor knows, what it sends, and what it can never do."
      />

      <div className="grid">
        <Card className="span-5">
          <span className="layer-icon"><ShieldCheck size={19} /></span>
          <p className="card-kicker">Read-only guarantee</p>
          <h2 className="section-title">Harbor can look. It cannot act.</h2>
          <ul className="privacy-list">
            <li><Check size={15} /> No transfer, trade, bill-pay, or account-change endpoints exist in the app.</li>
            <li><Check size={15} /> No bank or brokerage password is ever stored.</li>
            <li><Check size={15} /> Provider links are OAuth or manual. Credential-sharing flows are refused by policy.</li>
            <li><Check size={15} /> The advisor gets fixed read-only tools, never provider tokens or raw SQL.</li>
          </ul>
        </Card>

        <Card className="span-7">
          <span className="layer-icon"><Sparkles size={19} /></span>
          <p className="card-kicker">Advisor &amp; LLM</p>
          <div className="card-head card-head-tight">
            <h2 className="section-title">{status.isLive ? "Live model with explicit consent" : "Nothing leaves this server"}</h2>
            <Pill tone={status.isLive ? "positive" : "gold"}>{status.providerLabel}</Pill>
          </div>
          {status.isLive ? (
            <>
              <p className="muted-copy">
                Model <strong>{status.model}</strong>. When you allow data sharing, your messages and the financial context returned by the
                read-only tools are sent to <strong>{status.providerLabel}</strong>. Passwords, full account numbers, and provider tokens are
                never included.
              </p>
              <div className="consent-summary">
                <span className={status.consentGranted ? "dot dot-positive" : "dot dot-neutral"} />
                {status.consentGranted ? (
                  <span>Consent granted {status.consentAt ? "on " + formatDateTime(status.consentAt) : ""}.</span>
                ) : (
                  <span>Consent has not been granted. The advisor will ask before its first live message.</span>
                )}
                {status.consentGranted ? (
                  <button className="text-button text-button-danger" type="button" onClick={() => void revokeConsent()} disabled={revoking}>
                    {revoking ? <Spinner size={12} /> : null}
                    {revoking ? "Revoking…" : "Revoke consent"}
                  </button>
                ) : (
                  <Link className="text-link" to="/advisor">Open advisor</Link>
                )}
              </div>
              {revokeError ? <p className="form-error" role="alert">{revokeError}</p> : null}
            </>
          ) : (
            <p className="muted-copy">
              The local demo advisor is running. No AI model is called in this mode; responses are generated deterministically from your
              data. The live path is designed for a zero-retention provider and requires your explicit consent before any message is sent.
            </p>
          )}
          <p className="fine-print">
            Harbor records actions in the audit log, not your prompt text or tool results. Chat transcripts are stored locally so the
            conversation survives a refresh; clearing the conversation deletes them.
          </p>
        </Card>

        <Card className="span-7">
          <div className="card-head">
            <div>
              <p className="card-kicker">Audit log</p>
              <h2 className="section-title">What happened here</h2>
            </div>
            <span className="meta-text">Latest {Math.min(30, events.length)} of {events.length}</span>
          </div>
          {events.length === 0 ? (
            <p className="muted-copy">Nothing recorded yet.</p>
          ) : (
            <div className="audit-list">
              {events.slice(0, 30).map((event) => (
                <div className="audit-row" key={event.id}>
                  <span className={"dot dot-" + auditTone(event.action)} />
                  <div className="audit-main">
                    <strong>{auditLabel(event.action)}</strong>
                    {auditDetail(event) ? <span>{auditDetail(event)}</span> : null}
                  </div>
                  <time className="audit-time" dateTime={event.createdAt} title={formatDateTime(event.createdAt)}>
                    {formatRelativeTime(event.createdAt)}
                  </time>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="span-5">
          <span className="layer-icon"><Server size={19} /></span>
          <p className="card-kicker">Deployment posture</p>
          <h2 className="section-title">Kept close to home</h2>
          <ul className="privacy-list">
            <li><Lock size={15} /> Designed for LAN-only access behind Caddy with a locally trusted certificate.</li>
            <li><Lock size={15} /> Production sign-in uses OIDC/passkeys; the development login is refused when NODE_ENV=production.</li>
            <li><Lock size={15} /> No public listener, no port-forwarding, no telemetry, no third-party analytics.</li>
            <li><Lock size={15} /> Data lives in the local database. Encrypted backups and restore tests are part of deployment.</li>
          </ul>
        </Card>

        <Card className="span-12">
          <div className="card-head">
            <div>
              <p className="card-kicker">In one place</p>
              <h2 className="section-title">What Harbor stores</h2>
            </div>
          </div>
          <div className="storage-grid">
            <div>
              <h3>Financial data</h3>
              <p>Accounts, balances, transactions, holdings, goals, and the planning profile you save.</p>
            </div>
            <div>
              <h3>Conversations</h3>
              <p>Messages with the advisor, generated answers, and read-only tool-call summaries. Never raw provider credentials.</p>
            </div>
            <div>
              <h3>Account identity</h3>
              <p>Your OIDC email and display name for sign-in. No password is stored by Harbor.</p>
            </div>
            <div>
              <h3>Audit actions</h3>
              <p>Sign-ins, imports, consent changes, advisor runs, and errors—recorded with metadata, not prompt text.</p>
            </div>
          </div>
          <p className="fine-print">
            <CircleAlert size={13} /> Harbor is an informational planning tool, not a licensed financial, tax, or legal advisor.
          </p>
        </Card>
      </div>
    </div>
  );
}
