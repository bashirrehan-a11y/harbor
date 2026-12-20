# Harbor

**Private, read-only personal finance cockpit and advisor.** Harbor runs on your own network, reads the accounts you choose, explains what it sees, and never moves money.

> Status: working local MVP with read-only Plaid and SnapTrade connectors, encrypted provider-token storage, a sync worker, and a separate read-only advisor service for production. The code is in a private GitHub repository, and CI runs typecheck, tests, and the web build. Live provider credentials, live LLM/OIDC verification, and the Debian deployment still need real-environment validation. See [Current status](#current-status).

## What this is

- A LAN-only web app for a single household.
- A clear dashboard for net worth, cash flow, spending, goals, and holdings.
- A read-only advisor that can inspect financial data through a fixed set of tools. It cannot transfer money, pay bills, trade, or change an account.
- A private GitHub repository ([bashirrehan-a11y/harbor](https://github.com/bashirrehan-a11y/harbor)): the live configuration, database, and credentials never leave your network.

Reading this design with the money in mind:

- **US institutions.** Plaid Hosted Link is the integration for Truist, Chase, Citi, Bank of America, and E*TRADE; SnapTrade Personal is the integration for Fidelity. The provider code and gates are implemented and mock-tested, but no live provider credentials have been exercised yet.
- **Credentials are never Harbor's.** Live connections must use OAuth/hosted sign-in. If an institution only offers credential-sharing through Plaid, that institution stays on manual CSV import.
- **Advisor data sharing is explicit.** The local demo provider needs no external model. A live provider requires your consent in the app and is designed around DeepSeek models on a US zero-retention host. The official DeepSeek API is development-only and refused in production.
- **Hard limits are enforced in layers.** No transfer/trade/payment endpoints exist, advisor tools are allowlisted read-only queries, and provider tokens are never given to the browser or the model.

## Quick start (Windows or Linux development)

Requirements: Node.js 24+ and npm. (Harbor runs its TypeScript directly with Node's type stripping; no tsx or build step is needed for the server.)

```powershell
cd harbor
npm install
Copy-Item .env.example .env
npm run seed:demo
npm run dev
```

Open <http://localhost:5173>. The API runs on <http://127.0.0.1:8787> and Vite proxies `/api` to it. With the default local `.env`, choose **Continue as local developer**. That login path is refused when `NODE_ENV=production`.

Alternatively, build and serve the UI from the API on one port:

```powershell
npm run build
npm start
```

Then open <http://127.0.0.1:8787>. In development the API allows that origin even though `APP_URL` points at Vite.

Tests and checks:

```powershell
npm test          # node --test, one process (required under the DSH sandbox)
npm run typecheck
npm run check     # typecheck + tests + frontend build
```

The test suite covers deterministic analytics, CSV parsing, the read-only tool registry, the offline advisor loop, config guards, an authenticated API flow (manual account, CSV import/dedupe, advisor message, audit, logout), the restricted advisor DB role (including running the overview tools as that role), the separate advisor service and its API wiring, an end-to-end mock OIDC authorization-code flow (state/PKCE/nonce/signature checks, allowlist, and unverified-email rejection), and mocked Plaid/SnapTrade flows including OAuth/read-only gates, token encryption, sync, and API route wiring. A separate local check against an ephemeral **PostgreSQL 17** instance validated all migrations, the `harbor_advisor` role's grants and read-only settings, blocked direct base-table access, the advisor overview data, and the advisor service process end to end (health, unauthorized rejection, and a successful `/run`). A real psql 17.12 client then executed `infra/postgres-init/01-advisor-role.sql`, confirming the role settings and that a missing `ADVISOR_DB_PASSWORD` aborts initialization. A production-mode dry run also exercised the production API path against real PostgreSQL 17, the remote advisor service, and an HTTPS mock OIDC IdP trusted through `NODE_EXTRA_CA_CERTS`: production OIDC login, the secure `__Host` session cookie, `/api/overview`, advisor consent, and a remote-advisor request all succeeded. The Docker entrypoint invocation, live Pocket ID, live providers, and the Debian host remain to verify. A headless-Chrome smoke check verified login, dashboard, accounts, the manual-account modal, connections (including mocked configured provider states), privacy, the advisor chat, and mobile-width views; browser tests are not committed yet.

## Screenshots

Synthetic demo data only.

![Harbor dashboard](docs/screenshots/dashboard.png)

![Harbor advisor with evidence panel](docs/screenshots/advisor.png)

## Current status

### Working now

- **LAN-ready web interface**: dashboard, accounts, advisor, connections, privacy/audit, responsive CSS. UI is served by the API from `dist/public` after `npm run build`.
- **Authentication**: OIDC authorization-code + PKCE + state + nonce, allowlisted email, opaque server-side sessions, logout, dev-only fallback login. Production refuses `AUTH_MODE=dev` and requires HTTPS OIDC issuer/redirect URLs.
- **Storage**: embedded PGlite for local development/tests; Postgres via `DATABASE_URL` for deployment. SQL migrations run on startup.
- **Demo data**: synthetic accounts at the named institutions, six months of transactions, holdings, goals, and net-worth snapshots. Clearly labeled Demo data.
- **Manual path**: add manual accounts, import CSV transactions, automatic deduplication, audit trail.
- **Analytics**: net worth and trend, cash flow, savings rate, spending by category, holdings allocation, goals, recent activity.
- **Advisor**: provider abstraction, server-side read-only tool loop (9 tools), explicit live-data consent, conversation persistence, evidence panel, offline deterministic demo provider, OpenAI-compatible provider for a US-hosted DeepSeek model, and development-only official DeepSeek support.
- **API hardening**: CSRF header check + origin allowlist, rate limit on advisor messages, security headers/CSP, no-store API responses, body limits, parameterized SQL, no prompts/tool results in the audit log, generic 500 responses.
- **Plaid read-only linking**: Hosted Link only; an institution must return `oauth === true` before a Link token is created; reads only Transactions or Investments plus account balances; refuses credential-sharing links. Sync covers accounts, balances, transactions, and investment holdings; disconnect calls Plaid's Item removal and deletes local data.
- **SnapTrade Fidelity linking**: signed Personal API-key client using only read endpoints; Fidelity only; only read-type connections are synced; balances and holdings are normalized into the same tables. Trade-enabled connections are ignored and no trading methods exist in the client.
- **Provider token security**: Plaid access tokens and Hosted Link tokens are encrypted at rest with AES-256-GCM and per-record AAD. Keys live in the server environment, never in the browser, logs, or advisor context.
- **Sync worker**: a Postgres-only worker (`node src/worker/index.ts`) syncs Plaid and SnapTrade connections on an interval, with cross-process sync leases so the API and worker do not run the same sync concurrently. Compose includes a worker service. The UI also offers manual Sync controls.
- **Advisor isolation**: production requires the advisor to run as a separate process (`src/advisorService/`) using a Postgres role with `default_transaction_read_only = on` and SELECT only on the `advisor_*` views. The API calls it with an internal bearer token; Compose creates the role on first database initialization and includes the advisor service. Local PGlite development keeps the in-process fallback. Tests verify the role grants and run the overview tools while acting as that role.
- **Least-privilege service environments**: Compose gives the advisor only LLM and advisor settings, the worker only database/provider/token-encryption/sync settings, and the API its required application settings. In the API container, `LLM_API_KEY`, `POSTGRES_PASSWORD`, `ADVISOR_DB_PASSWORD`, and `ADVISOR_DATABASE_URL` are blanked; the database container alone receives the role-initialization passwords.
- **Database-aware health checks**: the API's `/api/health` and the advisor's `/health` probe their database with `SELECT 1` and return 503 (without leaking connection details) when it is unavailable; Compose uses these endpoints for container healthchecks.
- **Private source control and CI**: code is checked in on `main` at [bashirrehan-a11y/harbor](https://github.com/bashirrehan-a11y/harbor), which is private. GitHub Actions runs typecheck, the 48-test suite, and the web build on push/PR with no secrets; the initial run for the main push passed.
- **Ops assets prepared**: multi-stage Dockerfile, Docker Compose (Postgres + app + advisor + worker + Caddy), advisor role bootstrap SQL, Caddyfile with internal TLS, production env example, deployment runbook, and provider setup guide.

### Not yet implemented / needs the next milestone

- **Live Plaid and SnapTrade verification.** The connector code, encryption, sync worker, and UI are implemented and covered with fake clients, but no real Plaid or SnapTrade credentials have been used yet. Live Hosted Link, Plaid OAuth institution resolution, SnapTrade's Fidelity portal, real sync responses, and provider-side revocation still need a credentialed test pass. See [docs/PROVIDER_SETUP.md](docs/PROVIDER_SETUP.md).
- **Provider data coverage limits.** Plaid currently requests Transactions for banks/cards and Investments for E*TRADE; Liabilities, investment transactions, and identity data are not requested. SnapTrade syncs Fidelity investment accounts and holdings only—deposit accounts, non-USD accounts, and derivative positions such as options are skipped. Fidelity investment transactions are not synced yet. Accounts that disappear upstream are not automatically pruned locally; their rows/history remain until an explicit disconnect/removal (current accounts' holdings are refreshed on each successful sync).
- **Live LLM provider verification.** Both the official DeepSeek path and the OpenAI-compatible provider are implemented, but only the offline deterministic provider has been exercised end to end. A live DeepSeek host call needs a provider key.
- **Live OIDC IdP verification.** The OIDC path is implemented, production enforces HTTPS issuer/redirect URLs, and an end-to-end mock IdP test validates state, PKCE, nonce, signatures, the email allowlist, and unverified-email rejection. It has not yet been exercised against a live Pocket ID instance.
- **Debian deployment verification.** Compose/Caddy files (including the advisor service and sync worker) are prepared; the advisor role, migrations, read-only DB session, role-init psql script, advisor service, and production OIDC/advisor flow were validated locally (the last with an HTTPS mock IdP and private CA). The target Debian host, Docker Compose entrypoint invocation, live Pocket ID, local DNS, Caddy edge TLS trust, firewall rules, provider egress, live sync, and backup/restore still need to be verified there.
- **Committed browser E2E tests.** The built UI was verified with a manual headless-Chrome smoke check, including mocked configured provider states; automated browser tests are not in the repo yet.

## Architecture

```text
Browser (LAN) ── HTTPS + local CA ──▶ Caddy (LAN IP only)
                                         │
                                         ▼
                                  Harbor API (Node 24)
                                   ├─ sessions / OIDC / CSRF / CSP
                                   ├─ finance reads + manual CSV import
                                   ├─ Plaid Hosted Link + SnapTrade Fidelity link routes
                                   ├─ conversation / consent persistence + advisor HTTP client
                                   └─ database (Postgres production / PGlite local)
                                              ▲
                     sync worker: Plaid + SnapTrade ┘
                     (Postgres-only; periodic sync, cross-process lease)

                     Advisor service (separate process in production)
                      ├─ read-only Postgres role: SELECT only on advisor_* views
                      └─ read-only tool loop ──▶ LLM provider
```

Detailed decisions, data model, provider rules, and milestones: [docs/DESIGN.md](docs/DESIGN.md).

## Repository map

```text
src/shared/types.ts          API/domain types shared with the web app
src/core/analytics.ts        deterministic financial calculations
src/server/                  config, DB, migrations, seed, auth, routes, CSV import
src/server/plaid/            Hosted Link client, OAuth gate, token encryption, sync
src/server/snaptrade/        signed Personal API client, Fidelity read-only sync
src/worker/                  periodic Plaid/SnapTrade sync worker
src/advisorService/          separate advisor HTTP process (production)
src/advisor/                 provider abstraction, offline demo, read-only tools, agent loop
web/                         React + Vite + Recharts + TanStack Query
migrations/                  SQL schema, provider sync state, advisor-safe views + role grants
tests/                       Node test suite, including mocked provider and advisor-service flows
.github/workflows/ci.yml     typecheck, tests, and web build on push/PR (no secrets)
docker-compose.yml           app, advisor, worker, Postgres, Caddy (run from the repo root)
infra/Caddyfile              Caddy internal-TLS reverse proxy
infra/postgres-init/         first-init SQL that creates the read-only advisor role
docs/                        design, provider setup, threat model, deployment, read-only policy
Dockerfile                   multi-stage production image
```

## Advisor and LLM configuration

```text
LLM_PROVIDER=offline              deterministic local demo; no network, no consent required
LLM_PROVIDER=deepseek             official DeepSeek API; dev/synthetic only; requires ALLOW_OFFICIAL_DEEPSEEK_API=true
LLM_PROVIDER=openai-compatible    production path: DeepSeek model on a US zero-retention host
```

The official DeepSeek API is refused when `NODE_ENV=production`. Harbor expects production to use an OpenAI-compatible endpoint such as a US zero-retention host of DeepSeek weights, with your consent recorded in the app. The live provider sees your chat messages and the financial records returned by read-only tools—never passwords, full account numbers, provider tokens, or raw SQL access.

**Where the advisor runs:** local development runs the advisor loop in-process on PGlite. Production requires a separate advisor process:

```text
ADVISOR_SERVICE_URL=http://advisor:8788
ADVISOR_INTERNAL_TOKEN=<at least 24 characters; shared by API and advisor>
ADVISOR_DATABASE_URL=postgres://harbor_advisor:<password>@db:5432/harbor
ADVISOR_HOST=0.0.0.0
ADVISOR_PORT=8788
ADVISOR_DB_PASSWORD=<used once by the database entrypoint to create harbor_advisor>
```

The database entrypoint creates `harbor_advisor` on first initialization; migration 0003 grants it SELECT on the `advisor_*` views and nothing else. The role has `default_transaction_read_only = on` and the advisor service refuses to start if its connection is not read-only or if it uses a superuser. Compose starts the advisor only after Postgres is healthy and starts the API only after the advisor is healthy. Compose passes only `LLM_*`, `ADVISOR_DATABASE_URL`, `ADVISOR_INTERNAL_TOKEN`, `ADVISOR_HOST/PORT`, `NODE_ENV`, and `LOG_LEVEL` to the advisor container; provider credentials and the app DB password are not in its environment. In the API container Compose also blanks `LLM_API_KEY`, `POSTGRES_PASSWORD`, and the advisor DB URL/password, so only the DB/advisor containers receive those values; the worker gets only sync-relevant variables. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the runbook and the manual role-init command for an existing database.

## Provider configuration

Live linking is opt-in and server-side only. Configure these environment variables in the API (and in the worker for production); keep the values out of git and never paste them into screenshots or chat. Full steps are in [docs/PROVIDER_SETUP.md](docs/PROVIDER_SETUP.md).

```text
PLAID_CLIENT_ID=...          PLAID_SECRET=...          PLAID_ENV=sandbox|production
SNAPTRADE_CLIENT_ID=...      SNAPTRADE_CONSUMER_KEY=...
TOKEN_ENCRYPTION_KEY=...     # 32 random bytes, base64; required for Plaid and in production
SYNC_INTERVAL_SECONDS=900    # production worker; default 15 minutes
```

- Plaid uses Hosted Link only. An institution must resolve with `oauth === true`; credential-sharing institutions are refused and stay on CSV import. The requested Plaid products are Transactions or Investments, never Auth, Identity, Transfer, or Payment Initiation.
- **Plaid Production OAuth is gated by Plaid, not just by this code.** Real-institution use requires Plaid Production access plus Plaid's OAuth/compliance approval (application display information, company information, MSA, security questionnaire; LEI currently not enforced). Sandbox can test the flow with test data. If an institution is not approved for OAuth, Harbor refuses credential-sharing and the institution stays on manual import—do not add a credential fallback.
- SnapTrade uses a Personal API key, requests a read-only Fidelity connection, and only calls read endpoints. Trade-enabled SnapTrade connections are skipped. The SnapTrade key stays in the server environment; no SnapTrade credential is stored in the browser.
- Generate `TOKEN_ENCRYPTION_KEY` with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Losing or changing it makes existing encrypted Plaid tokens unreadable; key rotation is not implemented yet.
- The sync worker requires Postgres and runs as a separate Compose service. In local PGlite development, use the Connections page's **Sync now** controls. The worker command also supports `--once`.

## Security and read-only policy

See [docs/READ_ONLY.md](docs/READ_ONLY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), and [SECURITY.md](SECURITY.md).

Short version:

- No write capability exists in the codebase: no transfers, trades, bill-pay, or account changes.
- Live connections use provider-hosted sign-in (Plaid Hosted Link / SnapTrade's read-only Fidelity portal) and never collect bank passwords. Manual CSV import is the fallback.
- The advisor only gets allowlisted read-only tools over safe views. It cannot browse, run shell commands, query arbitrary SQL, or receive provider tokens. In production it runs in a separate process with a SELECT-only Postgres role; local development uses an in-process fallback.
- Every deployment is LAN-only at the Caddy edge; production OIDC/passkeys are required and the dev login is compiled out by configuration guard.

## Debian deployment

Start with [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), then [docs/PROVIDER_SETUP.md](docs/PROVIDER_SETUP.md). The prepared stack is Docker Compose (Postgres + app + advisor + sync worker + Caddy) and binds HTTPS only to the Debian machine's LAN IP. It has not been exercised on the target host yet; the deployment session will cover DNS/hosts, Caddy internal CA trust on the Windows browser, Pocket ID/OIDC setup, provider credentials, advisor role initialization, firewall checks, backups, and the smoke tests.

## License

Private project. Not licensed for redistribution.
