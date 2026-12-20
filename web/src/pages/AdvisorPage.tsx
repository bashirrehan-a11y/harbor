import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Check, CircleAlert, Lock, Send, ShieldCheck, Sparkles, Trash2 } from "lucide-react";
import type {
  AdvisorConversationResponse,
  AdvisorMessageView,
  AdvisorRunView,
  AdvisorStatusResponse
} from "../types";
import {
  ApiError,
  clearAdvisorConversation,
  getAdvisorConversation,
  getAdvisorStatus,
  grantAdvisorConsent,
  postAdvisorMessage
} from "../lib/api";
import { formatDateTime } from "../lib/format";
import { AdvisorMarkdown } from "../components/AdvisorMarkdown";
import {
  Card,
  ErrorState,
  LoadingState,
  PageHeader,
  Pill,
  Spinner
} from "../components/Ui";

function latestRunFor(messages: AdvisorMessageView[]): { message: AdvisorMessageView; run: AdvisorRunView } | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === "assistant" && message.run) return { message, run: message.run };
  }
  return null;
}

export function AdvisorPage() {
  const queryClient = useQueryClient();
  const statusQuery = useQuery<AdvisorStatusResponse>({ queryKey: ["advisor-status"], queryFn: getAdvisorStatus });
  const conversationQuery = useQuery<AdvisorConversationResponse>({ queryKey: ["advisor-messages"], queryFn: getAdvisorConversation });

  const [input, setInput] = useState("");
  const [pendingMessage, setPendingMessage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consentPending, setConsentPending] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const messages = conversationQuery.data?.messages ?? [];
  const status = statusQuery.data;
  const latestRun = useMemo(() => latestRunFor(messages), [messages]);
  const canChat = Boolean(status && (!status.consentRequired || status.consentGranted));

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pendingMessage, sending]);

  async function refreshConversationAndAudit(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["advisor-messages"] }),
      queryClient.invalidateQueries({ queryKey: ["audit"] })
    ]);
  }

  async function submitContent(raw: string): Promise<void> {
    const content = raw.trim();
    if (!content || sending) return;
    if (!status) return;
    if (status.consentRequired && !status.consentGranted) {
      setError("Allow LLM data sharing before using the live advisor.");
      return;
    }
    if (content.length > 4000) {
      setError("Messages must be 4,000 characters or fewer.");
      return;
    }
    setError(null);
    setInput("");
    setPendingMessage(content);
    setSending(true);
    try {
      await postAdvisorMessage(content);
      await refreshConversationAndAudit();
    } catch (err) {
      if (err instanceof ApiError && err.code === "llm_consent_required") {
        await queryClient.invalidateQueries({ queryKey: ["advisor-status"] });
      }
      await refreshConversationAndAudit().catch(() => undefined);
      setError(err instanceof Error ? err.message : "The advisor could not complete that request.");
    } finally {
      setSending(false);
      setPendingMessage(null);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void submitContent(input);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitContent(input);
    }
  }

  async function grantConsent(): Promise<void> {
    setConsentPending(true);
    setConsentError(null);
    try {
      await grantAdvisorConsent();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["advisor-status"] }),
        queryClient.invalidateQueries({ queryKey: ["audit"] })
      ]);
    } catch (err) {
      setConsentError(err instanceof Error ? err.message : "Could not record consent.");
    } finally {
      setConsentPending(false);
    }
  }

  async function clearConversation(): Promise<void> {
    if (messages.length === 0 && !pendingMessage) return;
    if (!window.confirm("Clear this conversation? The local transcript will be deleted.")) return;
    setClearing(true);
    setError(null);
    try {
      await clearAdvisorConversation();
      await refreshConversationAndAudit();
      setInput("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear the conversation.");
    } finally {
      setClearing(false);
    }
  }

  if (statusQuery.isLoading || conversationQuery.isLoading) {
    return (
      <>
        <PageHeader eyebrow="ADVISOR" title="Think it through." subtitle="A read-only planning partner for the numbers Harbor can see." />
        <LoadingState label="Opening the advisor" />
      </>
    );
  }

  if (statusQuery.isError || conversationQuery.isError || !status) {
    const message =
      statusQuery.error instanceof Error
        ? statusQuery.error.message
        : conversationQuery.error instanceof Error
          ? conversationQuery.error.message
          : "Could not load the advisor.";
    return (
      <>
        <PageHeader eyebrow="ADVISOR" title="Think it through." subtitle="A read-only planning partner for the numbers Harbor can see." />
        <ErrorState
          message={message}
          onRetry={() => { void statusQuery.refetch(); void conversationQuery.refetch(); }}
        />
      </>
    );
  }

  const showConsent = status.consentRequired && !status.consentGranted;

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="ADVISOR"
        title="Think it through."
        subtitle="A read-only planning partner for the numbers Harbor can see."
        actions={
          <button
            className="btn btn-secondary"
            type="button"
            onClick={() => void clearConversation()}
            disabled={clearing || sending || (messages.length === 0 && !pendingMessage)}
          >
            <Trash2 size={15} />
            {clearing ? "Clearing…" : "New conversation"}
          </button>
        }
      />

      <div className="advisor-status-row">
        <Pill tone={status.isLive ? "positive" : "gold"}>{status.providerLabel}</Pill>
        <span className="meta-text">model {status.model}</span>
        <span className="meta-separator" />
        <span className="meta-text">{status.isLive ? "Live provider" : "Offline demo mode"}</span>
      </div>

      {status.isLive && status.consentGranted ? (
        <div className="inline-note">
          <ShieldCheck size={16} />
          <span>
            Data sharing is allowed for {status.providerLabel} ({status.model}). You can revoke it in{" "}
            <Link to="/privacy">Privacy &amp; audit</Link>.
          </span>
        </div>
      ) : null}

      {!status.isLive ? (
        <div className="inline-note inline-note-warm">
          <Sparkles size={16} />
          <span>
            Local demo mode is active. No AI model is called and nothing leaves this server; responses are deterministic summaries of your data.
          </span>
        </div>
      ) : null}

      <div className="advisor-layout">
        <Card className="chat-panel">
          {showConsent ? (
            <div className="consent-card">
              <div className="consent-icon"><ShieldCheck size={22} /></div>
              <div>
                <h2>Before we send your data</h2>
                <p>
                  The live advisor sends your messages and the financial data returned by its read-only tools—balances, transactions,
                  goals, and holdings—to <strong>{status.providerLabel}</strong> ({status.model}). It never sends passwords, full account
                  numbers, or provider tokens.
                </p>
                <ul className="consent-list">
                  <li>The model can only call Harbor&apos;s read-only tools.</li>
                  <li>It cannot transfer money, trade, pay bills, or change an account.</li>
                  <li>Harbor logs the actions, not your prompt text or tool results.</li>
                </ul>
                {consentError ? <p className="form-error" role="alert">{consentError}</p> : null}
                <div className="consent-actions">
                  <button className="btn btn-primary" type="button" onClick={() => void grantConsent()} disabled={consentPending}>
                    {consentPending ? <Spinner size={15} light /> : <Check size={16} />}
                    {consentPending ? "Recording consent…" : "Allow data sharing"}
                  </button>
                  <Link className="btn btn-secondary" to="/privacy">Review privacy notes</Link>
                </div>
              </div>
            </div>
          ) : null}

          <div className={"chat-scroll" + (showConsent && messages.length === 0 ? " chat-scroll-short" : "")}>
            {messages.length === 0 && !pendingMessage && !showConsent ? (
              <div className="chat-empty">
                <div className="chat-empty-icon"><Sparkles size={22} /></div>
                <h2>What should we look at?</h2>
                <p>
                  Harbor can walk through your cash flow, find patterns in spending, check progress toward goals, or put your
                  investments in context. It only reads.
                </p>
                <div className="prompt-grid">
                  {status.suggestedPrompts.map((prompt) => (
                    <button
                      className="prompt-card"
                      key={prompt}
                      type="button"
                      onClick={() => { void submitContent(prompt); }}
                    >
                      <Sparkles size={14} />
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {messages.map((message) => (
              message.role === "user" ? (
                <div className="message message-user" key={message.id}>
                  <div className="message-bubble">{message.content}</div>
                </div>
              ) : (
                <div className="message message-assistant" key={message.id}>
                  <span className="assistant-avatar" aria-hidden="true"><Sparkles size={15} /></span>
                  <div className="message-body">
                    <div className="message-bubble message-bubble-assistant">
                      <AdvisorMarkdown>{message.content}</AdvisorMarkdown>
                    </div>
                    {message.run ? (
                      <div className="run-summary">
                        <span>{message.run.toolCalls.length} data lookup{message.run.toolCalls.length === 1 ? "" : "s"}</span>
                        <span className="meta-separator" />
                        <span>{message.run.durationMs ?? 0} ms</span>
                        {message.run.mode === "offline" ? (
                          <>
                            <span className="meta-separator" />
                            <span>local demo</span>
                          </>
                        ) : null}
                        <span className="meta-separator" />
                        <span>{formatDateTime(message.createdAt)}</span>
                      </div>
                    ) : null}
                  </div>
                </div>
              )
            ))}

            {pendingMessage ? (
              <>
                <div className="message message-user">
                  <div className="message-bubble">{pendingMessage}</div>
                </div>
                <div className="message message-assistant">
                  <span className="assistant-avatar" aria-hidden="true"><Sparkles size={15} /></span>
                  <div className="message-body">
                    <div className="message-bubble message-bubble-assistant typing-bubble" aria-label="Advisor is thinking">
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                    </div>
                  </div>
                </div>
              </>
            ) : null}
            <div ref={messagesEndRef} />
          </div>

          {error ? (
            <div className="inline-error" role="alert">
              <CircleAlert size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <form className="composer" onSubmit={onSubmit}>
            <label className="sr-only" htmlFor="advisor-input">Message Harbor</label>
            <textarea
              id="advisor-input"
              ref={textareaRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={canChat ? "Ask about spending, goals, or investments…" : "Allow data sharing to start the live advisor."}
              rows={2}
              maxLength={4000}
              disabled={!canChat || sending}
              aria-describedby="advisor-input-hint"
            />
            <div className="composer-foot">
              <span id="advisor-input-hint" className="composer-hint">
                {input.length > 3600 ? input.length + " / 4000 · " : ""}Enter to send · Shift+Enter for a new line
              </span>
              <button className="btn btn-primary" type="submit" disabled={!canChat || sending || input.trim() === ""}>
                {sending ? <Spinner size={15} light /> : <Send size={15} />}
                {sending ? "Thinking…" : "Send"}
              </button>
            </div>
          </form>
        </Card>

        <aside className="card evidence-panel" aria-label="Advisor evidence and data use">
          <div className="evidence-head">
            <div>
              <p className="card-kicker">Evidence &amp; data use</p>
              <h2 className="section-title">How that answer was made</h2>
            </div>
            <ShieldCheck size={20} className="evidence-icon" />
          </div>

          {latestRun ? (
            <>
              <div className="evidence-meta">
                <div><span>Provider</span><strong>{status.providerLabel}</strong></div>
                <div><span>Model</span><strong>{latestRun.run.model}</strong></div>
                <div><span>Mode</span><strong>{latestRun.run.mode === "offline" ? "Local demo" : "Live"}</strong></div>
                <div><span>Duration</span><strong>{latestRun.run.durationMs ?? 0} ms</strong></div>
              </div>

              <h3 className="evidence-subhead">Read-only lookups</h3>
              {latestRun.run.toolCalls.length === 0 ? (
                <p className="muted-copy">This reply did not need a data lookup.</p>
              ) : (
                <ul className="tool-list">
                  {latestRun.run.toolCalls.map((tool, index) => (
                    <li key={tool.name + "-" + index} className={tool.ok ? "" : "tool-error"}>
                      <span className="tool-status" aria-hidden="true">{tool.ok ? <Check size={13} /> : <CircleAlert size={13} />}</span>
                      <div>
                        <strong>{tool.name}</strong>
                        <span className="tool-args">{tool.argumentsSummary}</span>
                      </div>
                      <span className="tool-time">{tool.durationMs} ms</span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="evidence-usage">
                {latestRun.run.totalTokens !== null ? (
                  <>
                    <span>Input {latestRun.run.inputTokens?.toLocaleString("en-US") ?? "—"}</span>
                    <span>Output {latestRun.run.outputTokens?.toLocaleString("en-US") ?? "—"}</span>
                    <span>Total {latestRun.run.totalTokens.toLocaleString("en-US")} tokens</span>
                  </>
                ) : (
                  <span>Deterministic local summary · no tokens used</span>
                )}
              </div>
            </>
          ) : (
            <p className="muted-copy evidence-empty">
              Evidence from the next answer will appear here. Each lookup is read-only, and the actions are recorded in your audit log.
            </p>
          )}

          <div className="guardrail-list">
            <h3 className="evidence-subhead">Guardrails</h3>
            <p><Lock size={14} /> No transfer, trade, bill-pay, or account-change tools exist.</p>
            <p><Lock size={14} /> No browser, shell, or raw database access is available to the model.</p>
            <p><Lock size={14} /> No passwords, full account numbers, or provider tokens are shared.</p>
            <p><Lock size={14} /> The audit log records actions, not prompt text or tool results.</p>
          </div>

          <Link className="text-link" to="/privacy">Open privacy &amp; audit <span aria-hidden="true">→</span></Link>
        </aside>
      </div>
    </div>
  );
}
