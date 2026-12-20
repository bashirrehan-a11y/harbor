# Security policy

Harbor is a private, single-household project. Do not include real account numbers, balances, transaction descriptions, bank statements, provider tokens, API keys, or OIDC secrets in issues, pull requests, screenshots, or test fixtures.

## Reporting

Use a private GitHub security advisory for the repository, or contact the owner directly. Do not open a public issue with exploit details. Include the affected version/commit, a description, and a minimal reproduction using synthetic data.

## Design priorities

1. Never store or accept bank/brokerage passwords.
2. Never add a capability to move money, trade, pay bills, or change an account.
3. Keep finance data on the user's own network; production is LAN-only.
4. Treat the advisor as untrusted for action purposes: it only reads through a fixed tool registry and cannot obtain provider tokens.
5. Keep secrets out of git, logs, the browser, and the advisor.
6. Fail closed on configuration: production refuses dev login and the official DeepSeek API.

See [docs/READ_ONLY.md](docs/READ_ONLY.md), [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Current mitigations

- OIDC authorization code flow with PKCE/state/nonce and an allowlisted email; production requires HTTPS OIDC endpoints; opaque hashed sessions; HttpOnly/Secure/SameSite cookies. The flow is covered by a signed mock IdP test, including allowlist and unverified-email rejection.
- CSRF header + origin check; CSP/security headers; no-store API responses; body limits; advisor message rate limit.
- Parameterized SQL; fixed read-only advisor tools; masked account display; no-store API responses.
- Live LLM consent; production provider guard against the official DeepSeek API.
- Plaid Hosted Link OAuth-only gate; SnapTrade read-type Fidelity gate; no credential-sharing flows. Provider clients expose only read endpoints plus narrowly scoped connection lifecycle calls.
- AES-256-GCM encryption for Plaid access tokens and Hosted Link tokens, with per-record AAD and a 32-byte key held outside the database; SnapTrade's Personal API key is server env only and never sent to the browser.
- Sync leases prevent API/worker overlap; disconnect/removal paths delete local data and Plaid Items are revoked. Provider secrets are excluded from advisor views and browser responses.
- Production requires a separate advisor process with a bearer-token-protected internal endpoint. It connects as `harbor_advisor`, a non-superuser Postgres role with `default_transaction_read_only = on` and SELECT only on the `advisor_*` views; the service refuses to start if its session is not read-only. The API validates the returned result shape and persists the run.
- Private repo; ignored env/data files; npm install scripts disabled; container runs non-root with dropped capabilities.

## Known gaps

- Plaid/SnapTrade connectors, encryption, sync worker, and UI are mock-tested but not yet verified with live provider credentials; live Hosted Link, provider revocation, and real sync responses remain unverified.
- Plaid Liabilities and investment transactions, SnapTrade deposit accounts/transactions, and derivative positions are not imported.
- Service environments are separated: the advisor receives only its required settings, the worker receives only sync-relevant secrets, and the API does not receive the LLM key or the admin/advisor database passwords. The database container alone receives role-init passwords.
- The Docker/Caddy deployment (including the advisor service and worker) and the live Pocket ID flow have not been exercised on the target Debian host. Local checks against real PostgreSQL 17, the psql role-init script, the production-mode API with a remote advisor, and a mock HTTPS OIDC provider with a private CA passed.
- No committed automated browser E2E tests or third-party penetration test. A manual headless-Chrome smoke check of the built UI, including mocked configured provider states, was run; automated coverage is still a gap.

## Supported versions

Only the current main branch is supported. This project is not licensed for redistribution.
