-- Provider synchronization and Hosted Link session support.

ALTER TABLE connections ADD COLUMN IF NOT EXISTS institution_id TEXT;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS target_key TEXT;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS sync_state JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS last_sync_error TEXT;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS sync_locked_until TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS connections_institution_idx ON connections(provider, institution_id);

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS provider_account_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_connection_provider_uidx
  ON accounts(connection_id, provider_account_id)
  WHERE provider_account_id IS NOT NULL;

-- Securities can now come from multiple providers. A ticker is not guaranteed
-- (e.g. cash equivalents or private positions), and the same ticker may appear
-- at multiple providers, so identify by provider + provider security id.
ALTER TABLE securities DROP CONSTRAINT IF EXISTS securities_ticker_key;
ALTER TABLE securities ALTER COLUMN ticker DROP NOT NULL;
ALTER TABLE securities ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'demo';
ALTER TABLE securities ADD COLUMN IF NOT EXISTS provider_security_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS securities_provider_security_uidx
  ON securities(provider, provider_security_id)
  WHERE provider_security_id IS NOT NULL;

CREATE OR REPLACE VIEW advisor_holdings AS
SELECT
  h.account_id,
  a.name AS account_name,
  c.institution_name,
  COALESCE(sec.ticker, sec.name, sec.id) AS ticker,
  sec.name AS security_name,
  sec.asset_type,
  h.quantity,
  CASE WHEN h.price_cents IS NULL THEN NULL
       ELSE (h.price_cents::double precision / 100.0) END AS price_usd,
  CASE WHEN h.market_value_cents IS NULL THEN NULL
       ELSE (h.market_value_cents::double precision / 100.0) END AS market_value_usd,
  CASE WHEN h.cost_basis_cents IS NULL THEN NULL
       ELSE (h.cost_basis_cents::double precision / 100.0) END AS cost_basis_usd,
  h.as_of_date
FROM holdings h
JOIN accounts a ON a.id = h.account_id
JOIN connections c ON c.id = a.connection_id
JOIN securities sec ON sec.id = h.security_id;

-- A short-lived Hosted Link session. The link token itself is encrypted at
-- rest; the redirect only carries a random session id.
CREATE TABLE IF NOT EXISTS provider_link_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('plaid')),
  target_key TEXT NOT NULL,
  institution_id TEXT NOT NULL,
  institution_name TEXT NOT NULL,
  products TEXT NOT NULL,
  encrypted_link_token TEXT NOT NULL,
  hosted_link_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'expired')),
  error TEXT,
  connection_id TEXT REFERENCES connections(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS provider_link_sessions_user_idx ON provider_link_sessions(user_id, status);
CREATE INDEX IF NOT EXISTS provider_link_sessions_expires_idx ON provider_link_sessions(expires_at);
