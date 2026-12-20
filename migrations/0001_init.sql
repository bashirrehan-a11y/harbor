-- Harbor initial schema
-- Money is stored as integer cents in BIGINT columns. Read views expose USD numbers
-- to the API/advisor; amounts are exact for normal personal-finance magnitudes.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  oidc_subject TEXT UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oidc_states (
  state TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  institution_name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('plaid', 'snaptrade', 'manual', 'demo')),
  provider_connection_id TEXT,
  read_only BOOLEAN NOT NULL DEFAULT true CHECK (read_only = true),
  auth_method TEXT NOT NULL CHECK (auth_method IN ('oauth', 'manual', 'demo')),
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'syncing', 'error', 'disconnected')),
  products TEXT NOT NULL DEFAULT '',
  last_synced_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_connection_id)
);

-- Provider tokens/secrets belong here, encrypted at the application boundary.
-- The advisor role and the browser-facing API must never select this table.
CREATE TABLE IF NOT EXISTS provider_credentials (
  connection_id TEXT PRIMARY KEY REFERENCES connections(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('plaid', 'snaptrade')),
  encrypted_payload TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  official_name TEXT,
  type TEXT NOT NULL CHECK (type IN ('depository', 'credit', 'investment', 'loan', 'other')),
  subtype TEXT,
  mask TEXT,
  currency TEXT NOT NULL DEFAULT 'USD',
  current_balance_cents BIGINT NOT NULL DEFAULT 0,
  available_balance_cents BIGINT,
  is_liability BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS accounts_connection_idx ON accounts(connection_id);

CREATE TABLE IF NOT EXISTS balance_snapshots (
  id BIGSERIAL PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  snapshot_date DATE NOT NULL,
  balance_cents BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS balance_snapshots_date_idx ON balance_snapshots(snapshot_date);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  provider_transaction_id TEXT,
  date DATE NOT NULL,
  authorized_date DATE,
  name TEXT NOT NULL,
  merchant_name TEXT,
  amount_cents BIGINT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Uncategorized',
  pending BOOLEAN NOT NULL DEFAULT false,
  note TEXT,
  source TEXT NOT NULL CHECK (source IN ('plaid', 'snaptrade', 'manual', 'demo')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transactions_account_date_idx ON transactions(account_id, date DESC);
CREATE INDEX IF NOT EXISTS transactions_date_idx ON transactions(date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_provider_tx_uidx
  ON transactions(account_id, provider_transaction_id)
  WHERE provider_transaction_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS securities (
  id TEXT PRIMARY KEY,
  ticker TEXT NOT NULL,
  name TEXT NOT NULL,
  asset_type TEXT NOT NULL DEFAULT 'equity' CHECK (asset_type IN ('equity', 'etf', 'mutual_fund', 'bond', 'cash', 'other')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (ticker)
);

CREATE TABLE IF NOT EXISTS holdings (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  security_id TEXT NOT NULL REFERENCES securities(id) ON DELETE RESTRICT,
  quantity DOUBLE PRECISION NOT NULL,
  price_cents BIGINT,
  market_value_cents BIGINT,
  cost_basis_cents BIGINT,
  as_of_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, security_id)
);

CREATE TABLE IF NOT EXISTS financial_profile (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  risk_tolerance TEXT,
  investment_horizon TEXT,
  dependents INTEGER,
  tax_filing_status TEXT,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO financial_profile (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target_cents BIGINT NOT NULL CHECK (target_cents > 0),
  current_cents BIGINT NOT NULL DEFAULT 0 CHECK (current_cents >= 0),
  target_date DATE,
  category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('general', 'emergency_fund', 'retirement', 'debt_payoff', 'home', 'education', 'travel')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'paused')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS llm_consents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'conversation-and-selected-financial-context',
  granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS llm_consents_user_idx ON llm_consents(user_id, provider, model);

CREATE TABLE IF NOT EXISTS advisor_conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS advisor_conversations_user_idx ON advisor_conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS advisor_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES advisor_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS advisor_messages_conversation_idx ON advisor_messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS advisor_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES advisor_conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assistant_message_id TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('live', 'offline')),
  status TEXT NOT NULL CHECK (status IN ('ok', 'error')),
  tool_calls JSONB NOT NULL DEFAULT '[]'::jsonb,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  duration_ms INTEGER,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS advisor_runs_conversation_idx ON advisor_runs(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_user_idx ON audit_events(user_id, created_at DESC);

-- Read-only, safe projections. These are the only finance objects the advisor
-- role should be granted in a Postgres deployment.
CREATE OR REPLACE VIEW advisor_accounts AS
SELECT
  a.id,
  a.name,
  c.institution_name,
  c.provider,
  a.type,
  a.subtype,
  a.mask,
  a.currency,
  (a.current_balance_cents::double precision / 100.0) AS current_balance_usd,
  CASE WHEN a.available_balance_cents IS NULL THEN NULL
       ELSE (a.available_balance_cents::double precision / 100.0) END AS available_balance_usd,
  a.is_liability,
  c.last_synced_at
FROM accounts a
JOIN connections c ON c.id = a.connection_id;

CREATE OR REPLACE VIEW advisor_balance_snapshots AS
SELECT
  s.account_id,
  s.snapshot_date,
  (s.balance_cents::double precision / 100.0) AS balance_usd,
  a.is_liability,
  a.type AS account_type,
  c.institution_name
FROM balance_snapshots s
JOIN accounts a ON a.id = s.account_id
JOIN connections c ON c.id = a.connection_id;

CREATE OR REPLACE VIEW advisor_transactions AS
SELECT
  t.id,
  t.account_id,
  a.name AS account_name,
  c.institution_name,
  t.date,
  t.authorized_date,
  t.name,
  t.merchant_name,
  (t.amount_cents::double precision / 100.0) AS amount_usd,
  t.category,
  t.pending,
  t.note,
  t.source,
  t.created_at
FROM transactions t
JOIN accounts a ON a.id = t.account_id
JOIN connections c ON c.id = a.connection_id;

CREATE OR REPLACE VIEW advisor_holdings AS
SELECT
  h.account_id,
  a.name AS account_name,
  c.institution_name,
  sec.ticker,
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

CREATE OR REPLACE VIEW advisor_goals AS
SELECT
  g.id,
  g.name,
  (g.target_cents::double precision / 100.0) AS target_usd,
  (g.current_cents::double precision / 100.0) AS current_usd,
  g.target_date,
  g.category,
  g.status
FROM goals g;

CREATE OR REPLACE VIEW advisor_profile AS
SELECT risk_tolerance, investment_horizon, dependents, tax_filing_status, notes
FROM financial_profile
WHERE id = 1;

CREATE OR REPLACE VIEW advisor_connections AS
SELECT id, institution_name, provider, auth_method, read_only, status, products, last_synced_at
FROM connections;
