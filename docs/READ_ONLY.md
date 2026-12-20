# Read-only policy

Harbor exists to look, not to act. This page is the operational rule for every connector and every advisor tool.

## Allowed

- Read account metadata, balances, transactions, holdings, goals, and planning profile.
- Read credit-card liabilities (APR, due date, minimum payment) when explicitly included.
- Use OAuth/hosted sign-in where the user authenticates with the institution or provider.
- Use SnapTrade's read-only Fidelity connection through Fidelity Access.
- Accept manual CSV imports into manual accounts.
- Let the advisor read masked financial data through allowlisted SELECT-only tools.
- Manage the read-only grant itself: revoke a Plaid Item with `/item/remove`, and open a SnapTrade Connection Portal session with `connectionType: read` for Fidelity. These are connection lifecycle operations, not financial/account writes. SnapTrade's **Remove local data** action removes Harbor's copy only; the authorization remains until revoked at SnapTrade.

## Forbidden

- Transfers, ACH, wires, Zelle-like payments, bill pay, check deposit, or payment initiation.
- Buying, selling, trading, exercising options, or changing investment allocations.
- Opening, closing, freezing, or changing accounts, beneficiaries, limits, or credentials.
- Storing bank/brokerage usernames, passwords, or MFA secrets.
- Browser automation of institution sites or use of a logged-in banking session.
- Accepting Plaid's credential-entry flow as a silent fallback. Credential-only institutions use manual CSV import unless the user explicitly reviews and approves that institution's flow.
- Giving the advisor provider tokens, raw SQL, shell, browser, or arbitrary HTTP tools.
- Adding generic **write** helpers to a provider client "for later".

## Institution matrix

| Institution | Provider | Required auth | Data currently read | Fallback |
| --- | --- | --- | --- | --- |
| Truist | Plaid | Hosted Link; institution must have `oauth === true` | Transactions, account balances | Manual CSV |
| Chase credit card | Plaid | Hosted Link; OAuth institution only | Transactions, account balances | Manual CSV |
| Citi Costco card | Plaid | Hosted Link; OAuth institution only | Transactions, account balances | Manual CSV |
| Bank of America | Plaid | Hosted Link; OAuth institution only | Transactions, account balances | Manual CSV |
| E*TRADE | Plaid Investments | Hosted Link; OAuth institution only | Holdings, account balances | Manual CSV |
| Fidelity | SnapTrade Personal | Fidelity Access through a read-only portal connection | Investment-account holdings and balances | Manual CSV |

The provider clients and gates are implemented; live credentials have not been exercised yet. Plaid Liabilities, Plaid/Auth/Identity, investment transactions, and SnapTrade transactions/deposit accounts are not requested and are not yet read. E*TRADE is intentionally kept on Plaid rather than SnapTrade so that the integration used for it has no trading capability. SnapTrade is used only for Fidelity, and only read-type connections are accepted.

## Enforcement layers

1. **Permission layer:** request read products and scopes. Do not request Auth/Identity (unless a future reviewed need exists), Transfer, Payment Initiation, trading, or account-change capabilities. E*TRADE's provider integration must not be trade-enabled.
2. **Connector layer (implemented):** the Plaid and SnapTrade clients expose only reviewed read methods, plus narrowly scoped connection lifecycle calls (Plaid public-token exchange/Item removal, SnapTrade portal start). There are no transfer, trade, order, or account-change methods. The mock test suites exercise OAuth/read-only gates and sync behavior. A unit-test assertion that enumerates the clients' methods and fails on new write methods would make this stricter.
3. **Data layer (implemented for production):** `connections.read_only` is constrained to true. Safe `advisor_*` views are the only financial objects granted to the `harbor_advisor` role; migration 0003 grants SELECT on those views only. `provider_credentials`, `provider_link_sessions`, and base finance tables are never granted to the advisor. The role has `default_transaction_read_only = on`; the advisor service refuses to start without a read-only, non-superuser session.
4. **Advisor layer:** fixed tool registry (`src/advisor/tools.ts`); every handler is a SELECT over views. Unknown tool names, invalid arguments, and over-limit tool use are rejected. No raw SQL, browser, shell, or provider client is present. In production the tool loop runs in a separate bearer-token-protected advisor service using the `harbor_advisor` DB role; local PGlite development keeps an in-process fallback.
5. **Human layer:** live LLM data sharing requires explicit, provider/model-specific consent. The UI states that Harbor is read-only and not a licensed advisor.

## Review checklist for a new connector or tool

- [ ] Does the provider grant have any payment/trade/account-change product enabled? If yes, stop.
- [ ] Is the sign-in OAuth/hosted or otherwise credential-free from Harbor's perspective?
- [ ] Are new HTTP methods/endpoints listed in a read-only allowlist with tests?
- [ ] Does the sync write only local normalized records, never back to the institution?
- [ ] Are tokens stored server-side and encrypted at rest; excluded from advisor and browser?
- [ ] Does any new advisor tool only SELECT from approved views with bounded parameters?
- [ ] Does the audit log avoid prompt text, tool results, and secrets?
- [ ] Is there a manual-import fallback and a clear UI warning for unsupported accounts?
