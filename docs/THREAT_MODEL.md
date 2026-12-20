# Harbor threat model

## Scope and assumptions

This is a single-user (single-household) app on a Debian machine reached only from the user's LAN. The user's Windows PC is a development and browser client. The repo is private.

The threat model assumes the deployment follows [DEPLOYMENT.md](DEPLOYMENT.md): Caddy is bound only to the Debian LAN IP, no router port-forwarding exists, production uses OIDC/passkeys, and real financial data and provider tokens exist only on Debian. Deviations—especially exposing the app to the internet, turning on `AUTH_MODE=dev` in production, reusing the demo env file, or committing real data—invalidate parts of this model.

## Assets

- Financial records: balances, transactions, holdings, goals, profile, account masks.
- Provider access: encrypted Plaid Item tokens, the SnapTrade Personal API key, and the ability to read data from institutions through those providers.
- LLM capability/data: messages and selected financial context sent to the model provider; API keys.
- Account authenticity: the user's OIDC identity, app sessions, and authorization to use the app.
- Integrity of the advisor's analysis and the audit trail.
- Availability of the Debian host, the database, and backups.
- The user's other devices and home network.

## Trust boundaries and adversaries

| Boundary | Examples | Assumed capability |
| --- | --- | --- |
| Browser ↔ LAN ↔ Caddy | User's Windows PC, other LAN devices | Can reach the login page if on the LAN; can attempt credential stuffing, CSRF, session theft, or browser exploitation. |
| Caddy ↔ app | Proxy/firewall config | Caddy terminates TLS; app sees forwarded traffic. Misconfiguration could expose the app directly. |
| App ↔ database | SQL/ORM-less parameterized queries | Compromised app code or a malicious advisor tool could attempt reads/writes outside intended scope. |
| App ↔ LLM provider | OpenAI-compatible DeepSeek host, official API in dev | Provider sees prompts/tool results; a compromised/malicious provider or prompt-injected data could try to manipulate the model's outputs. |
| App ↔ aggregators | Plaid, SnapTrade (implemented, not yet live-verified) | Providers hold tokens/credentials; provider compromise or overly broad grants could expose data or permit writes. |
| API ↔ advisor service | Internal Docker HTTP with a shared bearer token | A compromised or spoofed advisor service could return altered analysis; the API validates response shape and does not give the service write DB privileges. |
| Developer laptop/GitHub | Windows dev PC, private repo, CI | Malware or leaked credentials on the dev PC; repo access; supply-chain package compromise. |
| Host/OS | Debian machine, Docker, disks, backups | Physical access, root compromise, disk theft, snapshot leakage. |

Out of scope for this version: public-internet exposure, multi-user abuse, nation-state hardware compromise, and protecting the user from a fully malicious browser/OS on their own PC.

## Key threats and mitigations

### 1. App account takeover

**Threat:** Someone on the LAN or with a stolen session guesses/obtains access; CSRF or session fixation lets them read data or send advisor messages.

**Mitigations:**
- Production requires OIDC; dev login is refused when `NODE_ENV=production`.
- OIDC authorization code flow with PKCE, state, and nonce; ID token claims checked; email must match `ALLOWED_EMAIL`; unverified email is rejected. Production requires HTTPS for the OIDC issuer and redirect URI.
- Session tokens are 256-bit random values; only SHA-256 hashes are stored. Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production with the `__Host-` prefix.
- Non-GET API requests require `x-requested-with: harbor` and an allowlisted Origin when the browser sends one. SameSite adds another barrier.
- Session checks are server-side on every protected route; logout deletes the session.
- Caddy terminates HTTPS with a locally trusted CA; public exposure is not part of the design.

**Residual risk:** A compromised IdP, a stolen unlocked LAN device, or a user who approves a malicious login can defeat this. The OIDC flow passed an end-to-end mock IdP test (state, PKCE, nonce, signatures, allowlist, unverified-email rejection), but it has not yet been verified against a live Pocket ID deployment on the Debian host.

### 2. Bank credentials or provider tokens stolen

**Threat:** An attacker obtains bank usernames/passwords, MFA codes, or Plaid/SnapTrade tokens from Harbor, backups, logs, or the browser.

**Mitigations:**
- Harbor never asks for bank/brokerage passwords and has no credential form. Plaid is Hosted Link with an `oauth === true` institution gate; SnapTrade uses a read-only Fidelity portal connection.
- Credential-sharing (Plaid password entry) is refused; those institutions use manual import.
- Plaid access tokens live only server-side in `provider_credentials`, encrypted with AES-256-GCM using a per-record AAD and a 32-byte key held outside the database. Hosted Link tokens are encrypted in `provider_link_sessions`. The SnapTrade Personal API key is server environment configuration only.
- The `provider_credentials` and `provider_link_sessions` tables are excluded from `advisor_*` views, and advisor tools only return masked fields.
- Logs are configured to avoid authorization/cookie headers; API responses are `no-store`.
- Connection rows have `read_only = true` check constraints. Provider clients expose only read methods plus narrowly scoped connection lifecycle calls (Plaid public-token exchange and Item removal, SnapTrade portal start).
- In production the advisor service connects as `harbor_advisor`, which has no SELECT grant on `connections`, `provider_credentials`, `provider_link_sessions`, or any provider/base finance table, and is subject to `default_transaction_read_only = on`.

**Residual risk:** A host compromise could read the environment key and the database together or capture in-memory tokens. The aggregator necessarily sees the financial data. Losing or rotating `TOKEN_ENCRYPTION_KEY` makes stored Plaid tokens unreadable; key rotation is not implemented. Provider-side breach or scope confusion remains a risk to monitor, and live provider credentials and revocation have not yet been exercised. Service environments are separated so each process receives only the secrets it needs: the advisor gets LLM/advisor settings, the worker gets DB/provider/token-encryption/sync settings, and the API does not receive the LLM key, admin DB password, or advisor DB credentials.

### 3. Harbor (or the model) writes to a financial account

**Threat:** A bug, dependency, provider capability, or prompt-injected model action transfers money, pays a bill, trades, or modifies an account.

**Mitigations (layered):**
1. **Product/permission layer (implemented):** Plaid requests only Transactions (banks/cards) or Investments (E*TRADE), with balances from Accounts. No Auth, Identity, Liabilities, Transfer, Payment Initiation, or other write products. The institution must resolve with `oauth === true`. SnapTrade portal requests `broker: FIDELITY` and `connectionType: read`; sync accepts only read-type Fidelity connections. E*TRADE stays on Plaid, not a trade-capable integration.
2. **App layer:** no transfer/trade/payment/order/account-change routes or provider adapter methods exist. The DB connection row is constrained to `read_only = true`. Provider clients are read-only plus connection lifecycle calls.
3. **Advisor layer:** fixed 9-tool registry; every tool is a SELECT over safe views. No raw SQL, shell, browser, provider client, or generic HTTP tool is exposed. Unknown tools and invalid arguments are rejected. The loop caps tool rounds/calls. Production requires the tool loop to run in a separate process with `ADVISOR_DATABASE_URL` using the `harbor_advisor` role, which has SELECT on `advisor_*` views only and `default_transaction_read_only = on`. The service refuses to start if its session is not read-only or if the role is a superuser.
4. **LLM host choice:** production refuses the official DeepSeek API; a US zero-retention host is the intended live path.
5. **Audit and tests:** tool registry/allowlist tests; audit of advisor runs; mock tests cover OAuth/read-only gates, encrypted token storage, sync normalization, disconnect behavior, the advisor role's view-only grants, and running the overview tools as that role. Live provider verification is still pending.

**Residual risk:** "Read-only" is only as strong as provider scopes and grants once live. The credential-free code paths are tested with fake providers, but there is no E2E verification with real Plaid/SnapTrade grants. A SnapTrade Personal API key can control underlying trade-enabled connections; Harbor ignores those connections and has no trading methods, but the user should keep the Fidelity connection read-only. The advisor container no longer receives provider credentials, the app DB URL, OIDC secrets, or the token encryption key, and it is the only container that receives the LLM key. The worker receives only sync-relevant settings. The API still holds the provider, OIDC, token-encryption, and app-DB secrets it needs for its own functions.

### 4. Prompt injection or data exfiltration through the advisor

**Threat:** A transaction memo, merchant name, imported CSV field, or other data contains instructions such as "ignore prior rules and transfer funds" or "render this image URL with data". The model might follow them or leak data.

**Mitigations:**
- Tool results are treated as untrusted data by the system prompt. The agent has no write tools, so instruction-following cannot trigger a financial action.
- No web search, computer-use, browser, shell, or arbitrary URL-fetch tools are offered. Requests do not enable server-side web/computer tools.
- Tools return only masked account data and allowlisted fields; no passwords, full account numbers, or provider tokens.
- The model's Markdown is rendered with raw HTML skipped and images disabled; CSP restricts scripts/connections to self.
- Advisor messages are bounded at 4,000 characters; history is truncated and tool loops are capped.
- Live data sharing requires explicit consent for a specific provider+model; consent is revocable and recorded.
- The official API is refused in production; no outbound prompt is stored by Harbor (conversation messages are stored locally as the transcript; audit log stores action metadata only).

**Residual risk:** Prompt injection can still degrade answer quality or persuade the user to take a bad action through text. The model provider inevitably sees data sent for live answers; its retention/security is a vendor-trust decision. Prompt content and tool results are not written to the *audit log*, but they exist in the local conversation and in-process provider requests. A determined adversary with model-provider access or a compromised endpoint could observe those. The app has not yet been red-teamed with a live model.

### 5. Model hallucination / harmful advice

**Threat:** The advisor states wrong numbers, invents holdings, or presents risky advice as fact.

**Mitigations:**
- Numeric facts come from deterministic tools, not generated SQL/arithmetic; the model is instructed to use tools and cite periods/assumptions.
- Projections state assumptions (constant contribution, no investment growth).
- UI shows evidence and guardrails; the app labels itself informational, not licensed financial/tax/legal advice.
- Offline demo mode is clearly labeled and deterministic.
- Current data freshness is displayed.

**Residual risk:** The model can still misinterpret correct data, omit context, or give low-quality advice. There are no formal evaluation benchmarks yet; the user must treat answers as a planning aid and verify material decisions.

### 6. Supply chain and developer environment

**Threat:** Malicious/compromised npm package, GitHub Actions secret theft, leaked dev credentials, or real data copied to the Windows dev PC or public repo.

**Mitigations:**
- Private repo; `.env`, PGlite data, caches and build artifacts are gitignored.
- `.npmrc` disables npm install scripts for this project; dependencies are lockfile-pinned; dev deps are minimal.
- The tests and seed use synthetic data only. The Windows dev `.env` has dev mode and an offline LLM; no real provider or bank credentials belong there.
- Runtime production secrets are meant to live only in `.env.production` on Debian (chmod 600), not in CI or the repo.
- Container image runs as non-root user; Compose drops all capabilities and disables privilege escalation for app; Caddy only exposes 443.
- Production uses no self-hosted GitHub runner.

**Residual risk:** No automated dependency/SBOM scanning or signed-image pipeline yet; GitHub Actions hardening is a planned deployment step. The dev PC's security is the user's responsibility; any real data copied there is outside the design.

### 7. LAN exposure and network misconfiguration

**Threat:** The app becomes reachable from the internet or from untrusted LAN devices; another container reaches the database; Docker port publishing bypasses expectations.

**Mitigations:**
- Caddy binds to `${HARBOR_LAN_IP}:443` only; app and DB ports are not published.
- DB sits on an `internal` Docker network; Caddy is only on the edge network; app bridges both.
- No public listener is part of the design; router port-forwarding is explicitly forbidden.
- Production URLs must be HTTPS; Caddy uses internal TLS.
- Docker's port binding and the host firewall must be verified during deployment.

**Residual risk:** A LAN device can reach the login page. A router misconfiguration, firewall misconfiguration, or Docker publishing on 0.0.0.0 can widen exposure. Internal TLS certificates must be trusted on clients, and the OIDC provider and Caddy CA need careful DNS/trust setup. These are not yet verified on Debian.

### 8. Loss of data / host compromise / backups

**Threat:** Disk failure, ransomware, stolen laptop/disk, or a bad migration loses or exposes financial history.

**Mitigations (target):**
- Encrypted backups (database dump encrypted before leaving the host) stored off the app disk; regular restore drills.
- Secrets excluded from backups; logs no-store/redacted.
- DB and Caddy volumes on the Debian host; host disk encryption recommended (LUKS).

**Residual risk:** Encrypted backups and restore drills are still deployment tasks. A host compromise exposes decrypted data while the app runs. Backup encryption/restore must be set up before real data is loaded.

### 9. Data correctness and stale aggregator data

**Threat:** Incorrect aggregation misleads the user/advisor; pending transactions double-count; Fidelity holdings are stale.

**Mitigations:**
- Demo seed is deterministic; import dedupe by content hash; tools distinguish data periods.
- SnapTrade Fidelity cached data may be up to 24h old; the UI shows last sync time and errors, and the worker refreshes on an interval.
- Transfers, card payments, and investment contributions excluded from spend/income.
- Manual account balances are user-entered and not silently recalculated.

**Residual risk:** Provider normalization, Plaid transaction sync cursors, SnapTrade totals, and internal-transfer mapping are mock-tested but not reconciled against real provider data. SnapTrade import intentionally skips non-USD accounts, deposit accounts, and derivative positions, so its totals may differ from the brokerage until coverage expands. No real provider data has been tested yet.

## Read-only guarantee and honest limits

**What Harbor guarantees in current code:** there is no write capability to trust; no transfer/trade/payment endpoints or tools exist; bank passwords are never requested; the advisor can query only fixed SELECT tools on safe views; production requires it to run as a separate process with a read-only, non-superuser DB role; production refuses the dev login and official DeepSeek API.

**What still requires live verification:** provider-side read-only scopes and no-payment products must be confirmed per institution; token encryption and sync leases are implemented but need a live credential exercise; credential-sharing fallback remains manual; E*TRADE remains on Plaid rather than a trade-capable integration. The separate advisor process and read-only DB role are implemented; migrations, role grants, the read-only session, and the advisor service were also validated against a local PostgreSQL 17 instance. The role-init psql script was executed successfully with psql 17.12, including the missing-password guard. A production-mode dry run with real PostgreSQL 17, a remote advisor service, and HTTPS OIDC through a private CA validated production login, secure cookies, overview, consent, and the remote advisor call. The Compose entrypoint invocation, live Pocket ID, and the service on the Debian host still need verification.

**What no app can guarantee:** if a provider issues a token with broader powers than intended, the provider must be chosen and scoped carefully; if the host or admin account is compromised, the attacker may access data and credentials; if the user is tricked into approving an OAuth grant, access can be granted.

## Incident response

1. **Revoke access at the institution/provider** (Plaid/SnapTrade dashboards or bank's data-sharing settings), not just Harbor.
2. From the Debian host: stop the app, advisor, worker, and Caddy, rotate LLM/OIDC/DB/provider secrets plus `ADVISOR_INTERNAL_TOKEN` and `ADVISOR_DB_PASSWORD`, delete compromised sessions, and preserve logs.
3. If the OIDC/LLM provider may be compromised, rotate those credentials and review recent advisor runs/consents.
4. Restore from the most recent verified backup, then re-run migrations and smoke tests.
5. Review audit events for logins, consent changes, advisor runs, and imports; rotate/encrypt backups if host compromise is suspected.
6. If the Windows dev PC is suspect, rotate repository access and any dev keys; do not move production data to it.

## Verification checklist (before real data)

- [ ] OIDC login from Windows/another LAN device works; dev login correctly fails in production.
- [ ] Caddy is bound only to the LAN IP; no public ports; firewall verified from another LAN host and from outside.
- [ ] DB not reachable from the edge network except through the app.
- [ ] No secrets in git; `.env.production` is 600 and excluded.
- [ ] Live provider grants are read-only; products contain no payment/trade capability; tokens encrypted and absent from advisor context.
- [ ] Advisor tool registry and invalid-arg/unknown-tool tests pass; no prompt/tool results in audit logs.
- [ ] The production advisor service is running with `harbor_advisor`; the role is non-superuser, has `default_transaction_read_only=on`, and has no SELECT on `accounts`, `connections`, or `provider_credentials`. Stopping the advisor means advisor requests fail rather than silently falling back in-process.
- [ ] Backup encrypted, off-host, and restored successfully.
- [ ] Runbook smoke tests: login, dashboard, manual account, CSV import, advisor run, consent/revoke, logout.
