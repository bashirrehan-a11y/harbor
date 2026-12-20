# Deployment runbook (Debian, LAN-only)

Status: the Docker Compose + Caddy assets (app + advisor service + sync worker + Postgres + Caddy) are prepared and reviewed, but this stack has **not been exercised on the target Debian host yet**. The deployment session will retry/verify each step below and record the host-specific values. Live Plaid/SnapTrade credentials have also not been exercised yet; see [PROVIDER_SETUP.md](PROVIDER_SETUP.md).

## 0. Information needed at deployment time

- Debian version and architecture (`cat /etc/os-release; uname -m`), and whether it is headless.
- SSH access from the Windows PC; the non-root login user.
- Whether Docker Engine + Compose plugin are already installed.
- The Debian machine's static/reserved LAN IP (used for `HARBOR_LAN_IP`).
- The hostname you want (for example `finance.home.arpa`) and how LAN DNS/hosts entries are managed.
- OIDC provider choice (Pocket ID recommended). Where it will run and which hostname it will use.
- Whether you own a domain usable on the LAN or will use internal names. Passkeys need a stable HTTPS origin.
- The US zero-retention host/model for DeepSeek, and how its API key will be provided.
- Plaid client ID/secret and environment (Sandbox for a dry run, Production/Trial for real data), plus confirmation that the needed read-only products and OAuth are enabled for the target institutions. No secret values should be sent in chat.
- A SnapTrade Personal API key (client ID + consumer key) and a Fidelity account to connect through the read-only portal.
- A generated 32-byte base64 `TOKEN_ENCRYPTION_KEY`, plus a safe backup plan for it (losing it makes Plaid tokens unreadable).
- Backup target (local encrypted disk, NAS, or another machine) and retention expectations.
- Confirmation that the browser(s) can trust a locally issued Caddy CA.

## 1. Topology

```text
Windows PC (browser) ── HTTPS:443 ──▶ Debian LAN IP
                                          │
                                     Caddy (edge network)
                                          │ reverse_proxy app:8787
                                     Harbor app (internal + edge) ── outbound: Plaid, SnapTrade, OIDC
                                          │ internal HTTP + bearer token
                                          ├──────────────▶ advisor (internal + edge) ── outbound: LLM host
                                          │                     │
                                          │                     └─ Postgres as harbor_advisor (read-only views only)
                                          └──▶ Postgres (internal only; app role)
                                                   ▲
                                     sync worker ──┘ (internal + edge) ── outbound: Plaid, SnapTrade
```

- Only Caddy publishes a port, and only on `HARBOR_LAN_IP:443`.
- App, advisor, worker, and Postgres ports are not published to the host.
- Postgres sits on an `internal` Docker network. Caddy is not on that network. The app, advisor, and worker bridge internal and edge only for database access and outbound calls; none has an inbound published port. The advisor is reachable to the API on the internal network via bearer-authenticated `/run`.
- The advisor starts before the app and uses the `harbor_advisor` Postgres role. The DB entrypoint creates that role on a fresh database; migration 0003 grants SELECT on the `advisor_*` views. The app owns migrations and starts after the advisor is healthy. The worker starts after the app is healthy.
- No router port-forwarding. The app is not a public-internet service.

## 2. Prepare the Debian host

1. Update the system and enable unattended security updates.
2. Install Docker Engine and the Compose plugin from the official Debian instructions. Add your daily user to the `docker` group, understanding that this is effectively root-equivalent on the host. A rootless Podman setup is a future alternative; it would need port/TLS adjustments.
3. Install Git, `curl`, and an encryption tool such as `age` for backups.
4. Reserve the Debian LAN address on your router (or configure it statically).
5. Enable host disk encryption if not already in place; this is the at-rest protection for database and Caddy volumes.
6. Confirm no public ports are forwarded on the router.

## 3. Hostname, DNS, and TLS

Choose a stable hostname, for example `finance.home.arpa`. Options:

- Add a local DNS record on a router/Pi-hole/AdGuard to the Debian LAN IP, or
- Add a hosts-file entry on each client (Windows: `C:\Windows\System32\drivers\etc\hosts`, run editor as Administrator):
  `192.168.1.50  finance.home.arpa`

The stack uses Caddy with `tls internal`; it creates a local CA. After first start:

```bash
# On Debian, from the harbor directory
docker compose --env-file .env.production cp caddy:/data/caddy/pki/authorities/local/root.crt ./harbor-root-ca.crt
```

Copy `harbor-root-ca.crt` to the Windows PC. Trust it for the browser/user:
PowerShell (current user, no admin required for CurrentUser store):

```powershell
Import-Certificate -FilePath .\harbor-root-ca.crt -CertStoreLocation Cert:\CurrentUser\Root
```

Then browse to `https://finance.home.arpa`. Passkeys/WebAuthn need this HTTPS origin to be trusted. Caddy should not be switched to a publicly trusted certificate unless you decide to expose the app differently; that would be a separate design.

If the OIDC provider uses a private CA, the app container's Node process must trust it via `NODE_EXTRA_CA_CERTS` and a mounted CA file. This trust chain, plus DNS resolution of the IdP hostname from inside the app container, must be verified during deployment.

## 4. OIDC provider (Pocket ID recommended)

Create a Pocket ID (or other OIDC) instance reachable at `OIDC_ISSUER` (for example `https://id.home.arpa`), with HTTPS certificates trusted by both the browser and the app container. Production configuration rejects non-HTTPS OIDC issuer or redirect URLs; plain HTTP is allowed only in non-production development/tests.

- Create a confidential client for Harbor.
- Redirect URI: `https://finance.home.arpa/api/auth/callback` (or the `OIDC_REDIRECT_URI` you set).
- Scopes: `openid email profile`.
- Set the allowed email in Harbor's `.env.production` (`ALLOWED_EMAIL`). The OIDC subject's email must match it.
- Harbor creates its own user record keyed by the OIDC subject after a successful login.
- Verify passkeys/sign-in work from the Windows browser before connecting any financial data.

Do not use the production environment with `AUTH_MODE=dev`. The app refuses that combination.

## 5. Secrets file

```bash
cd harbor
cp .env.production.example .env.production
chmod 600 .env.production
```

Fill in:

- `HARBOR_LAN_IP` — Debian LAN IP only; do not use `0.0.0.0` here.
- `HARBOR_HOSTNAME` — the hostname Caddy serves.
- `POSTGRES_USER`, `POSTGRES_DB`, and a long random URL-safe `POSTGRES_PASSWORD`; set `DATABASE_URL` with the same password.
- `APP_URL` and `OIDC_REDIRECT_URI` using the HTTPS hostname.
- OIDC issuer/client id/client secret and `ALLOWED_EMAIL`.
- `LLM_PROVIDER=openai-compatible`, the US host's base URL/model/key and label. Do not put the official DeepSeek API key here; the production guard refuses official DeepSeek.
- `TOKEN_ENCRYPTION_KEY` — 32 random bytes, base64. Required in production. Generate it with:
  `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`
  Keep a secure copy; losing or changing it makes existing encrypted Plaid access tokens unreadable. Encrypted tokens are inside database backups, so protect this key separately.
- Plaid: `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV=production`. Leave `PLAID_BASE_URL` unset. The app asks only for read products and only accepts OAuth institutions.
- SnapTrade: `SNAPTRADE_CLIENT_ID`, `SNAPTRADE_CONSUMER_KEY`. Leave `SNAPTRADE_BASE_URL` unset. The Personal key is server-only and identifies your own SnapTrade account.
- `SYNC_INTERVAL_SECONDS=900` by default. Keep `SEED_DEMO=false` for a live start. To preview the UI before real connections, use manual accounts and imports, or test with a separate dev database.
- Advisor isolation (required in production):
  - `ADVISOR_SERVICE_URL=http://advisor:8788` — internal service origin. Do not publish this port.
  - `ADVISOR_INTERNAL_TOKEN` — at least 24 random characters, shared by the API and advisor process. This is a server-to-server secret; never send it to the browser.
  - `ADVISOR_DB_PASSWORD` — a long URL-safe password. The Postgres entrypoint uses it to create/update the `harbor_advisor` role on first database initialization.
  - `ADVISOR_DATABASE_URL=postgres://harbor_advisor:<same-password>@db:5432/harbor` — used only by the advisor service. `harbor_advisor` has `default_transaction_read_only = on` and SELECT only on the `advisor_*` views.
  - `ADVISOR_HOST=0.0.0.0` and `ADVISOR_PORT=8788` are set for the advisor container; Compose also overrides the bind address. The service is not published.

Compose interpolates the advisor variables from `.env.production` and passes only `LLM_*`, `ADVISOR_DATABASE_URL`, `ADVISOR_INTERNAL_TOKEN`, `ADVISOR_HOST/PORT`, `NODE_ENV`, and `LOG_LEVEL` to the advisor container. Provider credentials, the app `DATABASE_URL`, OIDC secrets, and `TOKEN_ENCRYPTION_KEY` are not in its environment. The worker receives only `NODE_ENV`, `APP_URL`, `DATABASE_URL`, `TOKEN_ENCRYPTION_KEY`, `PLAID_*`, `SNAPTRADE_*`, and `SYNC_INTERVAL_SECONDS`; OIDC, LLM, and advisor secrets are not passed to it. In the API container Compose blanks `LLM_API_KEY`, `POSTGRES_PASSWORD`, `ADVISOR_DB_PASSWORD`, and `ADVISOR_DATABASE_URL`; those values are passed only where needed.

Generate secrets with a local tool, for example `openssl rand -base64 36` (adjust for URL safety if used inside `DATABASE_URL` or for `ADVISOR_DB_PASSWORD`). Never commit `.env.production` or paste secrets into chat/issues. Read [PROVIDER_SETUP.md](PROVIDER_SETUP.md) before the first live connection.

### Existing database volumes and the advisor role

The Postgres entrypoint's init SQL runs only when the data directory is first initialized. A fresh deployment is automatic. If you are upgrading an existing Harbor database volume (or create a new volume from a backup), create/refresh the role **before** the upgraded app runs migration 0003:

```bash
docker compose --env-file .env.production exec -T db sh -c \
  'psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -f /docker-entrypoint-initdb.d/01-advisor-role.sql'
```

The init SQL reads `ADVISOR_DB_PASSWORD` from the database container environment. If migration 0003 already ran before the role existed, it skipped the grants; run the grant block from `migrations/0003_advisor_view_grants.sql` again as the app role, or restore/redeploy so the migration runs after the role exists. The default Compose deployment is fresh, so this section is only for migrations of existing databases.

## 6. Start the stack

```bash
docker compose --env-file .env.production up -d --build
docker compose --env-file .env.production ps
docker compose --env-file .env.production logs -f app
```

The app runs migrations on startup. Check `/api/health` from inside the app container and then through Caddy; it probes Postgres with `SELECT 1` and returns 503 if the database is unavailable. The advisor's `/health` does the same. The Caddy port is published only on `HARBOR_LAN_IP`.

Check that the advisor service and worker started:
```bash
docker compose --env-file .env.production logs -f advisor
docker compose --env-file .env.production logs -f app
```
The advisor service logs a startup message and should stay running. It will exit with an error if its database session is not read-only, if its role is a superuser, or if the token is too short. If the API is up but advisor requests return 502, check the advisor logs and the `ADVISOR_SERVICE_URL` / token match.

Check that the worker started and is syncing:
```bash
docker compose --env-file .env.production ps
docker compose --env-file .env.production logs -f worker
```
If neither Plaid nor SnapTrade is configured, the worker logs `worker.disabled` and exits; Compose will not restart it because its restart policy is `on-failure`. If no provider connections exist yet, cycles are idle until you link accounts. If the app or worker cannot reach Postgres, check the `db` healthcheck and that `DATABASE_URL` uses the service name `db`.

## 7. Verify from the Windows browser

- [ ] `https://finance.home.arpa` resolves to the Debian LAN IP and the certificate is trusted.
- [ ] Sign-in redirects to the OIDC provider and returns; wrong emails are denied.
- [ ] Dashboard loads; LAN-only access works from the Windows PC.
- [ ] Connections shows Plaid and SnapTrade as configured. If credentials were added after startup, restart the app and worker first.
- [ ] Plaid: connect one OAuth institution. Plaid must not ask Harbor for a bank password; Hosted Link handles sign-in. On return, accounts/transactions appear and the connection is read-only. Test **Sync now**.
- [ ] SnapTrade: open the Fidelity portal, complete the read-only Fidelity Access flow, and confirm the redirect triggers a sync. Only Fidelity investment accounts/holdings should appear; a trade-enabled Fidelity connection must be ignored with a clear error.
- [ ] Confirm the worker logs successful `plaid.synced` / `snaptrade.synced` entries on its interval.
- [ ] Disconnect a test Plaid connection and confirm Plaid Item revocation plus local deletion. For SnapTrade, **Remove local data** deletes the local copy; revoke the authorization at SnapTrade if desired.
- [ ] Check provider token storage is not plaintext (for example, query `provider_credentials.encrypted_payload` and confirm a `v1.` envelope) and never appears in logs or browser responses.
- [ ] Verify the advisor process and role:
  ```bash
  set -a; . ./.env.production; set +a
  docker compose exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c "SELECT rolname, rolsuper, rolconfig FROM pg_roles WHERE rolname = 'harbor_advisor';"
  docker compose exec -T db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c "SELECT has_table_privilege('harbor_advisor','advisor_accounts','SELECT') AS view_ok, has_table_privilege('harbor_advisor','provider_credentials','SELECT') AS secret_ok, has_table_privilege('harbor_advisor','accounts','SELECT') AS base_ok;"
  ```
  Expect `rolsuper = f`, a `rolconfig` containing `default_transaction_read_only=on`, and privileges `view_ok = t`, `secret_ok = f`, `base_ok = f`. Also confirm `docker compose ps` shows no published host port for the advisor service.
- [ ] With the live provider configured, verify the API actually uses the advisor service: stop the `advisor` container, send an advisor message, and confirm the API returns an error rather than silently running the tool loop in-process. Start the advisor again afterward. The advisor logs should show startup and errors without tokens.
- [ ] No public port is open; from a network outside the LAN the host should be unreachable. Check router port-forwarding and the host firewall.
- [ ] Create a manual account and import a synthetic CSV; the Overview updates.
- [ ] Ask an advisor question only after consent is shown for the live provider; verify evidence and consent revocation.
- [ ] In the Debian terminal, confirm Caddy is bound to the LAN IP only: `ss -lntp | grep ':443'` (Docker proxy may show; verify the publish binding with `docker compose ps`).

Docker-published ports can bypass simple UFW rules. Binding to the LAN IP is the primary control; also restrict access to the LAN at the router/firewall. For a home LAN, do not forward 443 from the WAN.

## 8. Backups and restore

Before loading real data, set up encrypted off-host backups.

Example (high level; adapt paths/recipient):

```bash
cd harbor
set -a; . ./.env.production; set +a
mkdir -p /srv/harbor-backups && chmod 700 /srv/harbor-backups
docker compose --env-file .env.production exec -T db \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc \
  | age -r "$AGE_RECIPIENT" > "/srv/harbor-backups/harbor-$(date +%F-%H%M).dump.age"
```

- Store copies on a different device; test restore regularly.
- Database backups contain encrypted Plaid tokens and the SnapTrade-linked account data. Keep the backup encrypted and store `TOKEN_ENCRYPTION_KEY` separately; the SnapTrade Personal API key lives in `.env.production`, not in the database. Losing the encryption key requires relinking Plaid Items.
- `pg_dump` does not reliably carry cluster-level roles. After restoring into a fresh database, create the `harbor_advisor` role with `infra/postgres-init/01-advisor-role.sql` and rerun the advisor view grants before starting the advisor service. Role passwords live in `.env.production` (`ADVISOR_DB_PASSWORD`), not in the dump.
- Include the Caddy CA/private material? The Caddy data volume contains the internal CA private key; back it up if you want to preserve browser trust across rebuilds. Treat it as a secret.
- Restore test strategy: start a scratch Postgres, `age -d` the dump, `pg_restore --clean --if-exists` into a test database, then point a scratch app instance at it and sign in. Never test restores against the live database.

## 9. Updates and rollback

1. Back up first.
2. On Debian: `git pull` (private repo), inspect the diff, then `docker compose --env-file .env.production up -d --build`.
3. Migrations run automatically on app startup. Watch logs and health.
4. Rollback by checking out the previous commit, rebuilding, and `up -d`. Database migrations may not be backward compatible; restore the pre-update backup if needed.

## 10. Current deployment gaps

- The Docker/Caddy stack, including the advisor service and sync worker, has not been run on the Debian host yet.
- Plaid/SnapTrade connectors, token encryption, and the sync worker are implemented and mock-tested, but no live provider credentials have been exercised. Hosted Link/institution resolution, the SnapTrade Fidelity portal, provider revocation, and live sync responses must be verified.
- Plaid Liabilities and investment transactions, SnapTrade deposit accounts/transactions, and derivative positions are not imported. Reconcile expectations before relying on totals.
- The advisor process and role are implemented. A local **PostgreSQL 17** check (ephemeral embedded server) validated all migrations, the `harbor_advisor` role's grants and read-only settings, blocked base-table access, the advisor overview, and the advisor service process end to end. The role-init script was executed with a real psql 17.12 client, including the missing-`ADVISOR_DB_PASSWORD` guard. A production-mode dry run with real PostgreSQL 17, the remote advisor service, and an HTTPS mock OIDC IdP trusted via `NODE_EXTRA_CA_CERTS` validated production login, secure session cookies, overview, advisor consent, and the remote advisor call. The Docker Compose entrypoint invocation, the role bootstrap on the Debian host, live Pocket ID, and Caddy edge TLS trust still need verification there. The advisor container receives only its required environment variables, and only it receives `LLM_API_KEY`; the worker also receives only sync-relevant variables. The API does not receive the LLM key or the admin/advisor database passwords.
- OIDC IdP setup, internal-CA trust inside the app container, provider egress, and backup/restore must be verified with the user's real hostname, IP, and providers.
