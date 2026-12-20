# Provider setup: Plaid and SnapTrade

This is the operator guide for the read-only connections. It does not contain real credentials. Never paste client IDs, secrets, API keys, encryption keys, or real account data into chat, issues, screenshots, or the repository.

## What is implemented

- **Plaid**: Hosted Link with an OAuth-only gate, fixed targets for Truist, Chase, Citi, Bank of America, and E*TRADE, encrypted token storage, and sync for accounts, balances, transactions, and E*TRADE holdings. Plaid Liabilities, Auth, Identity, and investment transactions are not requested.
- **SnapTrade Personal**: a read-only Fidelity connection through the Connection Portal, synced from investment-account balances and holdings. Only read-type Fidelity connections are accepted; trade-enabled connections are ignored.
- **Safety**: provider clients expose only read endpoints plus narrow connection lifecycle calls. There are no transfer, trade, order, or account-change methods. Plaid credential-sharing is refused.
- **Automation**: a Postgres-only sync worker runs on an interval, with per-connection leases so the API and worker do not sync the same connection concurrently. Local PGlite development uses manual Sync controls.

**Verification status:** the provider code, UI, encryption, and sync paths are covered with fake provider clients and a browser smoke check with mocked configured state. Plaid and SnapTrade have **not** been exercised with live credentials yet. Treat the first real connection as a verification session and watch the app and worker logs.

## Before connecting anything

1. Choose whether this is a **Sandbox/dry-run** or a **live** setup. Keep them in separate database and .env files if possible. Never seed demo data into a live deployment.
2. Create a 32-byte base64 token encryption key:
   ```bash
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```
   Put it in `TOKEN_ENCRYPTION_KEY`. Store a separate protected copy: it decrypts Plaid access tokens and Hosted Link state. If it is lost, existing Plaid connections must be relinked.
3. Put provider credentials in the server environment only. Local development uses the ignored `.env`; production uses the ignored `.env.production` with appropriate file permissions. Restart the API and worker after changing configuration.
4. Keep the production app URL HTTPS (for example `https://finance.home.arpa`). The browser and the app/worker must be able to reach the providers' HTTPS endpoints.
5. Production also requires the separate advisor process and read-only Postgres role from [DEPLOYMENT.md](DEPLOYMENT.md); the API refuses to start in production without `ADVISOR_SERVICE_URL` and `ADVISOR_INTERNAL_TOKEN`, and the advisor service requires `ADVISOR_DATABASE_URL`. Configure those before the first production start.

### Environment summary

```dotenv
TOKEN_ENCRYPTION_KEY=base64-32-bytes

PLAID_CLIENT_ID=...
PLAID_SECRET=...
PLAID_ENV=sandbox
# PLAID_BASE_URL=          # normally unset

SNAPTRADE_CLIENT_ID=...
SNAPTRADE_CONSUMER_KEY=...
# SNAPTRADE_BASE_URL=       # normally unset

SYNC_INTERVAL_SECONDS=900
```

- `PLAID_ENV` must be `production` when `NODE_ENV=production`; the app refuses a production deployment pointing at Plaid Sandbox.
- A provider is enabled only when its complete credential set is present. Partial credentials fail configuration at startup.
- `TOKEN_ENCRYPTION_KEY` is required in production and whenever Plaid is configured. SnapTrade alone does not require it, but production still requires it for the app as a whole.

## Plaid

### Real-world access gate

Plaid's production OAuth access has prerequisites outside Harbor. Plaid documents these on the [OAuth guide](https://plaid.com/docs/link/oauth/) and in its Dashboard:

- You need Plaid Production access (a paid plan or Trial) to use OAuth against real institutions.
- Plaid OAuth approval and the compliance-center registration requirements must be complete for the institutions you want. Plaid may require company information, application display information, the Plaid Master Services Agreement, a security questionnaire, and (currently not enforced) an LEI. These can take time to review.
- OAuth institution availability is shown in the Plaid Dashboard. Harbor's gate requires the institution record returned by Plaid to say `oauth === true`. Some institutions may still have a mix of OAuth and credential-based Items during a migration; Harbor intentionally accepts only the OAuth path.
- Sandbox OAuth can be tested without live bank data. Plaid uses its sample OAuth flow for institution-specific OAuth tests; the data returned is Sandbox data.

If Plaid production OAuth approval is not in place for an institution, Harbor will refuse to start a credential-sharing Link session. That institution stays on manual CSV import. Do not attempt to work around this by adding a credential flow to Harbor.

### Set up

1. In the Plaid Dashboard, create or open your team and copy the `client_id` and `secret` for the environment you are using. Put them into `PLAID_CLIENT_ID` and `PLAID_SECRET`. Set `PLAID_ENV=sandbox` or `PLAID_ENV=production`.
2. Make sure the Plaid application has access to the read products Harbor requests: Transactions for the bank/card targets, and Investments for E*TRADE. Harbor requests no Auth, Identity, Liabilities, Transfer, or Payment Initiation products.
3. Restart the API. For production, also restart the sync worker. The startup log should show `plaidConfigured: true` and the chosen environment (never the secret). The Connections page should show Plaid as **OAuth ready**.
4. On the Connections page, choose a target and press **Connect**. Harbor searches Plaid for that institution through the server, requires `oauth === true`, creates a Hosted Link token, and sends the browser to Plaid's hosted page.
5. Complete the institution sign-in on Plaid's page. Do not enter credentials into Harbor; Harbor has no credential form. On completion, Plaid redirects to `APP_URL/connections?plaid_session=...`. The server retrieves the public token using `/link/token/get`, exchanges it, checks the institution and granted products again, stores the access token encrypted, and performs an initial sync.
6. The connection appears in the list with a read-only pill, sync status, and **Sync now** / **Disconnect** controls. The initial sync can take a few seconds; failures keep the connection and show an error for a later sync.

### Current Plaid flow details

- **Hosted Link only.** No Plaid Web SDK script or embedded Link is loaded. The browser receives a hosted URL on plaid.com.
- **No public webhook.** Harbor uses `/link/token/get` after the Hosted Link return. That works on a LAN-only deployment; it does not need to receive a public webhook. A Plaid webhook can be added later if desired.
- **Redirect configuration.** This desktop Hosted Link flow sets `hosted_link.completion_redirect_uri` to `APP_URL/connections?plaid_session=<random>`. It does not pass a Plaid Link `redirect_uri`. Register/allowlist URLs only if your Plaid account or a future mobile flow requires it; for native mobile Hosted Link, Plaid requires an additional registered `redirect_uri` and universal link setup that Harbor does not implement.
- **Institution targets.** Harbor's fixed target list is intentionally narrow. A target is resolved through `/institutions/search` and checked with `/institutions/get_by_id`. If no OAuth institution with the required product is found, the connection is refused and the institution stays on manual import.
- **OAuth approval.** OAuth institution availability is controlled by Plaid, not by Harbor. Harbor requires `oauth === true`; do not approximate that check with a name match.
- **Products.** Banks/cards: Transactions plus Accounts for balances. E*TRADE: Investments plus Accounts for balances. Liabilities, Auth, Identity, and investment transactions are not fetched yet.
- **Token encryption.** The access token is stored in `provider_credentials` as a `v1` AES-256-GCM envelope with the connection ID as associated data. Hosted Link tokens are stored encrypted in `provider_link_sessions` and are short-lived. Neither is sent to the browser or the advisor.
- **Disconnect.** The UI calls `/item/remove` at Plaid and then deletes the local connection, accounts, transactions, holdings, snapshots, and credentials. If Plaid does not confirm revocation, Harbor still removes local data and tells you to revoke manually in the Plaid Dashboard. `/item/remove` is a connection-revocation call, not a money movement.
- **Sync freshness and errors.** The connection list shows last sync time and error text. The worker or **Sync now** retries. Plaid cursors are stored only after a sync pass; transaction updates are idempotent.

### Sandbox test notes

- Sandbox responses are test data, not your accounts. Never mix Sandbox and Production credentials or databases.
- Sandbox institution search/OAuth behavior may differ from Production. If a real target resolves as non-OAuth in Sandbox, do not weaken the gate; test the OAuth path with a Sandbox institution that reports OAuth, and verify real targets after Production access is approved.
- Use synthetic/minimal accounts for first live tests if Plaid offers a suitable test path. Do not include real account data in screenshots or committed fixtures.

## SnapTrade Personal (Fidelity)

### Access model

SnapTrade's [Personal API key](https://docs.snaptrade.com/docs/personal-api-key) identifies your own SnapTrade account. There is no per-user SnapTrade secret in Harbor; the client ID and consumer key stay in server environment. Harbor signs every API-key request with the Personal key. The request-signing rules are documented in [Request Signatures](https://docs.snaptrade.com/docs/request-signatures).

Harbor's SnapTrade client exposes only:

- `POST /snapTrade/login` to generate a Connection Portal URL for **Fidelity** with `connectionType: read`.
- `GET /authorizations` to find Fidelity read-type connections.
- `GET /accounts/all`, `GET /accounts/{accountId}/positions/all`, and `GET /accounts/{accountId}/balances/v2` for read-only data.

There are no trade, order, or account-change methods. The sync intentionally ignores Fidelity authorizations whose type is not `read` and any non-Fidelity connection. If your Fidelity connection in SnapTrade is trade-enabled, reconnect it through the read-only portal; do not expect Harbor to use the trade connection.

### Set up

1. Create a SnapTrade Personal account, verify your email, and enable two-factor authentication.
2. Open the [API Key page](https://dashboard.snaptrade.com/api-key), create a Personal API key, and put its client ID and consumer key into `SNAPTRADE_CLIENT_ID` and `SNAPTRADE_CONSUMER_KEY`.
3. Restart the API and worker. Connections should show SnapTrade as **Read-only ready**. No SnapTrade key is returned to the browser.
4. Press **Open Fidelity portal**. Harbor creates a Connection Portal URL with `broker: FIDELITY`, `connectionType: read`, and `immediateRedirect: true`. The browser leaves Harbor for the SnapTrade portal. Complete the Fidelity Access flow there.
5. SnapTrade redirects back to `APP_URL/connections?status=SUCCESS&connection_id=...` (or `ERROR` / `ABANDONED`). The page triggers a server-side Fidelity sync. If the sync fails, the error is shown; use **Sync Fidelity** to retry.
6. If Fidelity is already connected in the SnapTrade Dashboard, you can use **Sync Fidelity** without opening the portal. If it is not read-only, the sync refuses it and asks you to reconnect read-only.
7. **Remove local data** deletes Harbor's local SnapTrade connection and synced data. It does **not** revoke the SnapTrade authorization. Revoke that in the SnapTrade Dashboard if you no longer want it. This keeps Harbor's SnapTrade path free of provider write calls beyond the portal session it starts.

### Current limits

- Only **investment** accounts are imported. Fidelity deposit/cash-management accounts are skipped.
- Only USD accounts and USD positions are imported. Non-USD rows are skipped and counted in the sync result.
- Derivative-style positions (options, futures, CFDs, tokenized assets, indexes) are skipped. Holdings for stocks, ETFs, mutual funds, bonds, cash equivalents, and similar instruments are imported.
- SnapTrade holdings and balances can be up to 24 hours old. The UI shows sync freshness; do not treat it as a live quote.
- Fidelity investment transactions are not synced yet. Manual CSV import remains the fallback for those.
- The sync uses one local Fidelity connection row; multiple Fidelity authorizations that are read-type are merged into that local connection.
- Accounts that disappear from a provider (or fall out of the read-only scope) are not automatically pruned from the local database; their rows and history remain until an explicit disconnect/removal. Current accounts' holdings are refreshed on every successful sync.

## Sync worker

The API performs an initial sync after a link completion and offers manual Sync controls. For ongoing production sync:

- The worker requires Postgres via `DATABASE_URL`; it refuses local PGlite because PGlite is single-process. In local development use the Connections page's **Sync now** controls instead.
- The Compose worker service starts after the app is healthy. It calls the same Plaid/SnapTrade sync code and uses database leases. If neither provider is configured it logs `worker.disabled` and exits; Compose's `on-failure` policy does not restart it.
- `SYNC_INTERVAL_SECONDS` defaults to 900 seconds (15 minutes). A manual `node src/worker/index.ts --once` runs one pass and exits.
- Worker logs contain event metadata and provider error messages, not access tokens or API keys. Review logs for `plaid.sync_failed` / `snaptrade.sync_failed`.
- The API and worker must share the same `TOKEN_ENCRYPTION_KEY`; otherwise the worker cannot decrypt Plaid tokens.

## First live verification checklist

Do this with a small, synthetic or low-risk test account if possible, and never paste real data into tests or screenshots.

- [ ] Startup logs show `plaidConfigured` and/or `snapTradeConfigured` as expected, without secrets.
- [ ] Connections shows the configured provider(s) ready and no target has a stale error.
- [ ] Plaid: target resolution returns an OAuth institution with the required product. Hosted Link opens on Plaid's site; no credential form is shown in Harbor. Return succeeds and accounts/transactions (or holdings for E*TRADE) appear.
- [ ] Plaid: the connection list shows read-only, the expected products, and a successful sync. A manual Sync now succeeds.
- [ ] Plaid: the encrypted token field starts with `v1.` and no plaintext token is in logs, API responses, or the browser.
- [ ] Plaid: Disconnect removes the Plaid Item and deletes local accounts/holdings/transactions for that connection.
- [ ] SnapTrade: the portal opens Fidelity with read-only consent, returns to Connections, and the automatic sync imports only Fidelity investment holdings/balances. A trade-enabled Fidelity connection is refused with a clear message.
- [ ] SnapTrade: Remove local data removes local data but does not claim to revoke the authorization at SnapTrade.
- [ ] Worker: after the interval, logs show successful sync events for linked connections. A second worker cannot sync the same connection at the same time.
- [ ] The advisor can answer questions using the new data through its fixed tools, but receives no provider tokens and no raw SQL ability.
- [ ] Back up and restore a scratch copy using the runbook; verify the encrypted tokens do not work without the separate key, and that the key is protected.

## Verification status and remaining gaps

This guide assumes the connector code is correct but has not been validated against live Plaid/SnapTrade accounts. Before relying on it for real planning:

- Complete a live Plaid Sandbox test and a Plaid Production/OAuth approval test.
- Complete a live SnapTrade Fidelity read-only connection test.
- Review the remaining gaps in [README](../README.md#current-status), [DESIGN](DESIGN.md), [THREAT_MODEL](THREAT_MODEL.md), and [DEPLOYMENT](DEPLOYMENT.md): live LLM verification, live OIDC/Pocket ID, and Debian deployment are still pending. Production also requires the separate advisor service and read-only Postgres role described in [DEPLOYMENT](DEPLOYMENT.md).
