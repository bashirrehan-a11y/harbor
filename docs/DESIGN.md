# Harbor design

## Goal and boundaries

Harbor is a private, single-household, LAN-only finance cockpit with a read-only advisor. It brings together data from US financial institutions, computes deterministic summaries, and gives the user a place to think through decisions without giving any software the ability to move money.

### Non-goals

- No money movement: no ACH, wires, bill pay, transfers, trades, orders, account opening/closing, or beneficiary changes.
- No bank password storage or browser automation of bank sessions.
- No multi-user tenancy or public-internet exposure in this design.
- No tax, legal, or licensed investment advice.
- No auto-execution of recommendations. The app cannot act on the user's behalf.

## Fixed decisions

| Area | Decision |
| --- | --- |
| Country / institutions | US only. Truist, Chase, Citi Costco, Bank of America, E*TRADE, Fidelity, and future institutions. |
| Banking / cards | Plaid, Hosted Link OAuth-only (implemented; live credential verification pending). Products: Transactions plus account balances from Accounts. No Auth, Identity, Liabilities, Transfer, or payment products. |
| E*TRADE investments | Plaid Investments (implemented; live verification pending): holdings and balances. Deliberately kept off SnapTrade so no trade-capable integration is used for it. |
| Fidelity | SnapTrade Personal read-only connection through Fidelity Access (implemented; live verification pending). Investment accounts only. No trade scope. |
| Credential-only institutions | Manual CSV import only. Plaid's credential-entry flow is not accepted by default. |
| Manual fallback | Manual accounts plus CSV transaction import, with deduplication. |
| Authentication | OIDC authorization code + PKCE + state + nonce, allowlisted email. Dev login is only for local development and refused in production. |
| Network | LAN-only. Caddy binds only the Debian LAN IP with `tls internal`; no public ports. |
| Repo | Private GitHub repository. No real data or secrets in git. |
| LLM model | DeepSeek family. Production: a US zero-retention OpenAI-compatible host. Official DeepSeek API is development-only. |
| Advisor isolation | No bank/brokerage tokens, no raw SQL, no browser/shell. Fixed read-only tools. Production runs it as a separate process with a SELECT-only Postgres role and `default_transaction_read_only = on`; local PGlite development keeps an in-process fallback. |
| Scope | Single user; all finance data belongs to that household. |

## Current versus target deployment shape

```text
CURRENT (local dev)                         TARGET (Debian production)
Browser ── HTTP localhost ──▶ Vite/API       Browser ── HTTPS (internal CA) ──▶ Caddy
              │                                  │
              ▼                                  ▼
     API + in-process advisor            Harbor API ── sessions, finance, imports, conversation persistence
              │                                  │  │
              ▼                                  │  └── internal HTTP + bearer ──▶ advisor service
        PGlite file/DB                           ▼                                      │
                                          Postgres (app role + harbor_advisor role) ◀──┘
                                                 ▲
                            sync worker (Plaid + SnapTrade) ┘
```

Local development runs the advisor loop in the same Node process on PGlite. The sync worker requires Postgres. In production, the API forwards the history to a separate advisor process; that process connects with `ADVISOR_DATABASE_URL` as the `harbor_advisor` role, which has `default_transaction_read_only = on` and SELECT only on the `advisor_*` views. The API persists conversations, consent, and runs; the advisor process only reads and calls the LLM. Compose brings up the advisor service before the API and includes the role initialization in the database entrypoint.

## Components

- **Web** (`web/`): React + Vite, React Router, TanStack Query, Recharts. No external fonts, analytics, or third-party scripts.
- **Server** (`src/server/`): Fastify. OIDC/dev authentication, session cookies, CSRF/origin checks, security headers, finance reads, manual account creation, CSV import, audit, advisor API, provider linking routes, static UI serving.
- **Providers** (`src/server/plaid/`, `src/server/snaptrade/`): direct read-only HTTP clients, OAuth/read-type gates, encrypted Plaid token storage, and normalized sync into the shared tables.
- **Sync worker** (`src/worker/`): Postgres-only process that periodically syncs Plaid and SnapTrade connections using database sync leases. Compose runs it as a separate service.
- **Analytics** (`src/core/analytics.ts`): pure query/aggregation code using the `advisor_*` views. All amounts exposed to the app and tools are USD numbers; the database stores integer cents.
- **Advisor** (`src/advisor/`): OpenAI-compatible provider, deterministic offline provider, tool schemas/executor, agent loop, and the runner that switches between the in-process local path and the remote service.
- **Advisor service** (`src/advisorService/`): internal Fastify process with a bearer-token-authenticated `/run` endpoint. Production requires it; it uses the SELECT-only DB role and never handles cookies, UI, or provider tokens.
- **Database** (`migrations/`): schema, indexes, safe views, and grants for the advisor role. Seed data is synthetic and deterministic.
- **Infra**: Docker Compose at the repo root, Caddyfile and advisor-role initialization under `infra/`, production env template at the repo root.

## Data model (summary)

Tables:

- `users`, `sessions`, `oidc_states`: account/session state.
- `connections`: one provider link. `read_only` is `NOT NULL CHECK (read_only = true)`; provider and auth method are constrained. Migration 0002 adds `institution_id`, `target_key`, `sync_state` (Plaid cursor), `last_sync_error`, and `sync_locked_until` (cross-process lease). Manual, demo, Plaid, and SnapTrade rows share the table.
- `provider_credentials`: encrypted Plaid Item access tokens (AES-256-GCM, versioned envelope, per-connection AAD), excluded from advisor views. SnapTrade's Personal API key is read from the environment and is not stored in this table.
- `provider_link_sessions`: short-lived Plaid Hosted Link sessions. Link tokens are encrypted at rest with a per-session AAD; redirects carry only a random session id. SnapTrade connection portal links are not stored; the portal redirects back to the app.
- `accounts`, `balance_snapshots`, `transactions`, `securities`, `holdings`. Migration 0002 adds provider account ids and provider-aware security identity; tickers are no longer globally unique, allowing the same security at two providers.
- `financial_profile`, `goals`.
- `llm_consents`: provider+model-specific consent with grant/revoke timestamps.
- `advisor_conversations`, `advisor_messages`, `advisor_runs`: local transcript and per-turn provider/model/tool/token metadata.
- `audit_events`: action/metadata log without prompt text or tool results.

Advisor-safe views:

- `advisor_accounts`: masked account metadata and balances, no credentials.
- `advisor_balance_snapshots`
- `advisor_transactions` (includes account/institution names)
- `advisor_holdings`
- `advisor_goals`
- `advisor_profile`
- `advisor_connections` (read-only flags and metadata)

All account identifiers exposed in the UI are internal UUIDs; only last four digits of account numbers are stored. No full account numbers, routing numbers, or SSNs are requested.

**Advisor DB role:** the Compose database entrypoint creates `harbor_advisor` from `ADVISOR_DB_PASSWORD` on first initialization, sets `default_transaction_read_only = on` and a 30-second `statement_timeout`, and migration 0003 grants it USAGE on `public` plus SELECT on every `advisor_*` view only. It is not granted access to `connections`, `provider_credentials`, `provider_link_sessions`, user/session tables, or any base finance table. The advisor service refuses to start if its connection is not read-only or if the role is a superuser.

## Data flows

### Manual data

1. User creates a manual account on the Accounts page.
2. User uploads or pastes CSV transactions for that account.
3. Server validates/sanitizes rows, computes a content hash per row, and inserts with `ON CONFLICT DO NOTHING`, so re-imports are idempotent.
4. Account balances are user-entered and are not recalculated from imported transactions. This is stated in the UI.
5. Import/account creation is recorded in the audit log.

### Provider sync

1. **Plaid:** the user picks one of the fixed targets (Truist, Chase, Citi, Bank of America, E*TRADE). The server searches Plaid with read-only products, resolves the institution, requires `oauth === true`, and only then creates a Hosted Link token. The browser is sent to Plaid's Hosted Link page. On return, the server retrieves the public token through `/link/token/get`, exchanges it for an Item, re-checks the institution and granted products, stores the access token encrypted, and performs an initial sync. There is no credential-sharing fallback and no public webhook dependency for LAN-only use.
2. **SnapTrade:** the server creates a Connection Portal login with `broker: FIDELITY` and `connectionType: read`. After the portal returns, the server lists authorizations and accepts only Fidelity read-type connections; account and holdings calls use only read endpoints. Trade-enabled Fidelity connections are skipped. The Personal API key stays in server configuration; no SnapTrade credential is stored in the browser or database.
3. The API and sync worker share a database lease per connection so they do not run the same sync concurrently. Plaid cursors are persisted only after a sync pass; repeated syncs are idempotent.
4. Sync normalizes accounts, balances, transactions, holdings, and securities into the shared tables. Plaid is used for bank/card transactions and E*TRADE holdings; SnapTrade is used for Fidelity investment accounts and holdings. Plaid liabilities/investment transactions and Fidelity investment transactions are not imported yet.
5. Sync freshness is shown. Fidelity cached data may be up to 24 hours old; the UI does not present it as live quotes.
6. Plaid disconnect calls `/item/remove` (connection revocation, not a financial write) and deletes local data. SnapTrade's **Remove local data** action deletes the local copy only; the user revokes the authorization at SnapTrade if desired. No money movement, trade, order, or account-change endpoint exists in either client.
7. The Connections UI displays whether each provider is configured and any sync error; token encryption keys and provider keys stay in server environment.

### Advisor turn

1. UI posts a message.
2. The API requires consent when the provider is live, stores the user message, and loads the last 12 conversation messages. Local development invokes the loop in-process; production sends the history to the advisor service over an internal bearer-token-authenticated HTTP endpoint.
3. The loop sends a system prompt + history + fixed tool definitions to the configured provider. In production the loop runs in the advisor process, which holds the LLM key and connects to Postgres only as `harbor_advisor`.
4. The provider can request tools by name. The loop validates arguments, executes against `advisor_*` views only, returns JSON results, and records the tool name/argument summary/duration in the result returned to the API.
5. Up to six tool rounds and ten tool calls are allowed.
6. The API stores assistant text with a run row containing provider, model, mode, tool calls, tokens, and duration. Tool results and prompts are not written to the audit log. The advisor service does not store conversations.
7. UI shows the answer with an evidence panel listing the lookups and guardrails.

## Advisor tool list

- `get_overview` — net worth, cash, investments, debt, cash flow, spending, recent activity, goals, profile.
- `get_accounts`
- `get_transactions` — max 50 rows, filters validated with Zod.
- `get_spending_by_category`
- `get_cash_flow`
- `get_investments`
- `get_goals`
- `get_profile`
- `project_goal` — constant contribution, no investment growth assumed.

No tool writes to the database, calls a provider API, accesses the network, or opens a browser.

## Analytics semantics

- Cash flow and spending exclude categories matching `Transfer`, `Internal Transfer`, `Credit Card Payment`, and `Investment Contribution`.
- Income categories: `Income`, `Payroll`, `Interest`, `Dividends`, `Dividend`, `Bonus`.
- A positive amount in an expense category reduces that category's net spending; a negative amount in an income category reduces income.
- Net worth = asset account balances − liability account balances. Credit/loan balances are positive liability values.
- Savings rate = (income − spending) / income over the displayed window.
- Current partial months are included.
- Demo net worth snapshots are synthetic month-end/current points; they are not reconstructed from transaction history.

## Security architecture

- **Authentication:** OIDC code + PKCE + state + nonce; email must match `ALLOWED_EMAIL`; `email_verified === false` is rejected. Production requires HTTPS OIDC issuer and redirect URLs; non-production builds may use a plain-HTTP local IdP. Opaque 256-bit session tokens are stored hashed; cookie is HttpOnly/SameSite=Lax and Secure in production (`__Host-` prefix). The flow is covered by an end-to-end mock IdP test; live Pocket ID remains unverified.
- **CSRF:** non-GET `/api/` requests require `x-requested-with: harbor`; a present Origin must be allowlisted. SameSite=Lax adds another layer.
- **Headers:** Helmet CSP `default-src 'self'`, script/img/frame restrictions, no inline scripts, HSTS when secure, Referrer-Policy, no-store for API responses.
- **Rate limiting:** advisor message endpoint 20/minute; further auth rate limiting is planned.
- **Secrets:** runtime env on the Debian host; production env file is gitignored and should be chmod 600. No provider secrets in the repo. Bank passwords are never requested. Plaid access/link tokens are encrypted at rest with AES-256-GCM; the key (`TOKEN_ENCRYPTION_KEY`) is outside the database. SnapTrade's Personal API key is env-only.
- **Read-only:** no financial write capability in app code or tools; DB `CHECK (read_only = true)`; Plaid product allowlist (Transactions/Investments), SnapTrade read-type Fidelity gate, read-only client method lists, and mock tests all enforce it. The production advisor process uses a Postgres role that is read-only at the transaction level and has SELECT granted only on `advisor_*` views. See [READ_ONLY.md](READ_ONLY.md).
- **Advisor isolation:** in production the API never runs the tool loop itself. The advisor service is a separate Fastify process with only `GET /health` and bearer-protected `POST /run`; it is not published by Compose and is reachable only on the internal networks. Its minimal config loader reads only LLM settings, `ADVISOR_DATABASE_URL`, `ADVISOR_INTERNAL_TOKEN`, host/port, node env, and log level; Compose does not pass it provider credentials, the app DB URL, OIDC secrets, or `TOKEN_ENCRYPTION_KEY`. The API supplies the conversation history; the advisor process has no cookies, OIDC, provider tokens, or write paths. The shared `ADVISOR_INTERNAL_TOKEN` must be at least 24 characters and is redacted from logs.
- **Internal service auth:** the API sends `Authorization: Bearer` to the advisor; the advisor compares tokens in constant time, rejects invalid bodies with Zod, and returns generic error responses. The API validates the advisor's response shape before persisting it.
- **LLM:** production guard rejects official DeepSeek; live provider requires explicit per-provider/model consent; tools only return masked account data; no server-side web search/computer use is enabled in our requests; outbound prompts are not persisted by the app.
- **Network:** production edge binds Caddy to the LAN IP only. Docker internal network isolates DB from Caddy. No public listener or port-forwarding.
- **Audit:** sign-ins, imports, consent changes, advisor runs/errors, manual accounts, and conversation clears are recorded. Metadata only; no prompt text or tool results.

## Current implementation gaps

- Plaid and SnapTrade code paths, encryption, worker, and UI are implemented and mock-tested, but none has been exercised against live provider credentials. Plaid OAuth institution resolution and Hosted Link behavior, SnapTrade's Fidelity portal, provider revocation, and live sync responses still need verification. Data coverage is intentionally limited: Plaid Liabilities and investment transactions are not requested; SnapTrade imports Fidelity investment accounts only, skipping deposit accounts, non-USD accounts, and derivative positions. Fidelity investment transactions are not synced. Accounts that disappear upstream are retained locally until an explicit disconnect/removal, while holdings are refreshed for current accounts on each successful sync.
- Production advisor isolation is implemented and the advisor container receives only its required settings (LLM config, advisor DB URL/token, host/port, log level); provider credentials, the app DB URL, OIDC secrets, and the token encryption key are not passed to it. The sync worker also receives only its database, provider, token-encryption, APP_URL, and interval settings. Compose blanks `LLM_API_KEY` for the API, so only the advisor container receives it. The API still loads the rest of `.env.production` and receives some values it does not use (for example `ADVISOR_DB_PASSWORD`); splitting the API environment is pending.
- Live model calls (official DeepSeek development API or a US-hosted OpenAI-compatible endpoint) have not been exercised against a real provider yet; the offline provider is covered end to end.
- OIDC is covered by config tests and an end-to-end mock IdP test (including PKCE, state, nonce, signature, allowlist, and unverified-email rejection), but no live Pocket ID test has been run.
- Docker/Caddy stack and Debian deployment are prepared, not verified.
- Browser-level checks were run manually (login, dashboard, accounts, modal, connections including mocked configured provider states, privacy, advisor, mobile widths); an automated browser test suite is not committed yet.
- Database backups, encryption at rest, firewall rules, and restore drills are deployment-time tasks.

## Milestones

1. **Foundation (this milestone):** design docs, local app, demo/manual data, deterministic analytics, read-only advisor, local API, UI, tests, deployment assets.
2. **Live provider connections:** Plaid Hosted Link OAuth-only flow, SnapTrade Personal Fidelity, token encryption, sync worker, freshness/error UI, disconnect/local removal, and manual fallback messaging are implemented. Remaining: live credential verification and broader provider coverage (liabilities, investment transactions).
3. **Isolation hardening:** separate advisor process and read-only DB role are implemented. Provider env split, broader rate limits, and dependency scanning remain.
4. **Debian deployment:** DNS/hosts, Caddy CA trust, OIDC provider, firewall, backups/restore test, smoke tests from Windows browser.
5. **Advisor quality:** evals, prompt-injection suites, answer citations, more planning tools, local model option.
