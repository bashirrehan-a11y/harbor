import type { QueryExecutor } from "../server/db.ts";
import type {
  AccountView,
  AllocationSlice,
  CashFlowSummary,
  CategorySpending,
  DataMode,
  GoalView,
  HoldingView,
  InvestmentSummary,
  MonthCashFlow,
  NetWorthPoint,
  NetWorthSummary,
  OverviewResponse,
  ProfileView,
  SpendingSummary,
  TransactionView
} from "../shared/types.ts";

const EXCLUDED_CATEGORIES = new Set(["transfer", "internal transfer", "credit card payment", "investment contribution"]);
const INCOME_CATEGORIES = new Set(["income", "payroll", "interest", "dividends", "dividend", "bonus"]);

function normalizeCategory(category: string): string {
  return category.trim().toLowerCase();
}

export function isExcludedCategory(category: string): boolean {
  return EXCLUDED_CATEGORIES.has(normalizeCategory(category));
}

export function isIncomeCategory(category: string): boolean {
  return INCOME_CATEGORIES.has(normalizeCategory(category));
}

export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function toIsoDate(date: Date): string {
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate());
}

export function todayIso(now: Date = new Date()): string {
  return toIsoDate(now);
}

function parseIsoDate(iso: string): Date {
  const [year, month, day] = iso.slice(0, 10).split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1, 12, 0, 0, 0);
}

export function addDaysIso(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setDate(date.getDate() + days);
  return toIsoDate(date);
}

export function monthKeyOf(iso: string): string {
  return iso.slice(0, 7);
}

export function monthStartIso(monthKey: string): string {
  return monthKey + "-01";
}

export function addMonthsToMonth(monthKey: string, delta: number): string {
  const [year, month] = monthKey.split("-").map(Number);
  const date = new Date(year, (month ?? 1) - 1 + delta, 1, 12, 0, 0, 0);
  return date.getFullYear() + "-" + pad2(date.getMonth() + 1);
}

export function monthLabel(monthKey: string): string {
  const date = parseIsoDate(monthKey + "-01");
  return new Intl.DateTimeFormat("en-US", { month: "short" }).format(date);
}

export function monthRange(months: number, now: Date = new Date()): { monthKeys: string[]; startDate: string; endDate: string } {
  const safeMonths = Math.min(12, Math.max(1, Math.trunc(months)));
  const currentMonth = monthKeyOf(todayIso(now));
  const monthKeys: string[] = [];
  for (let i = safeMonths - 1; i >= 0; i -= 1) {
    monthKeys.push(addMonthsToMonth(currentMonth, -i));
  }
  return { monthKeys, startDate: monthStartIso(monthKeys[0] ?? currentMonth), endDate: todayIso(now) };
}

function tsSelect(column: string): string {
  return "CASE WHEN " + column + " IS NULL THEN NULL ELSE to_char(" + column + " AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\".\"MS\"Z\"') END";
}

export async function getAccounts(db: QueryExecutor): Promise<AccountView[]> {
  const rows = await db.query<{
    id: string;
    name: string;
    institutionName: string;
    provider: string;
    type: AccountView["type"];
    subtype: string | null;
    mask: string | null;
    currency: string;
    currentBalance: number;
    availableBalance: number | null;
    isLiability: boolean;
    lastSyncedAt: string | null;
  }>(
    `SELECT id, name, institution_name AS "institutionName", provider, type, subtype, mask, currency,
            current_balance_usd AS "currentBalance", available_balance_usd AS "availableBalance",
            is_liability AS "isLiability",
            ${tsSelect("last_synced_at")} AS "lastSyncedAt"
       FROM advisor_accounts
      ORDER BY is_liability, institution_name, name`
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    institutionName: row.institutionName,
    provider: row.provider,
    type: row.type,
    subtype: row.subtype,
    mask: row.mask,
    currency: row.currency,
    currentBalance: Number(row.currentBalance),
    availableBalance: row.availableBalance === null ? null : Number(row.availableBalance),
    isLiability: row.isLiability,
    lastSyncedAt: row.lastSyncedAt
  }));
}

export async function getHoldings(db: QueryExecutor): Promise<InvestmentSummary> {
  const rows = await db.query<{
    accountId: string;
    accountName: string;
    institutionName: string;
    ticker: string;
    securityName: string;
    assetType: string;
    quantity: number;
    price: number | null;
    marketValue: number | null;
    costBasis: number | null;
    asOfDate: string | null;
  }>(
    `SELECT account_id AS "accountId", account_name AS "accountName", institution_name AS "institutionName",
            ticker, security_name AS "securityName", asset_type AS "assetType",
            quantity, price_usd AS price, market_value_usd AS "marketValue", cost_basis_usd AS "costBasis",
            as_of_date::text AS "asOfDate"
       FROM advisor_holdings
      ORDER BY account_name, market_value_usd DESC NULLS LAST`
  );
  const holdings: HoldingView[] = rows.map((row) => ({
    accountId: row.accountId,
    accountName: row.accountName,
    institutionName: row.institutionName,
    ticker: row.ticker,
    securityName: row.securityName,
    assetType: row.assetType,
    quantity: Number(row.quantity),
    price: row.price === null ? null : Number(row.price),
    marketValue: Number(row.marketValue ?? 0),
    costBasis: row.costBasis === null ? null : Number(row.costBasis),
    asOfDate: row.asOfDate
  }));

  const totalValue = round2(holdings.reduce((sum, h) => sum + h.marketValue, 0));
  const labels: Record<string, string> = {
    equity: "Stocks",
    etf: "ETFs",
    mutual_fund: "Mutual funds",
    bond: "Bonds",
    cash: "Cash",
    other: "Other"
  };
  const byType = new Map<string, number>();
  for (const holding of holdings) {
    const label = labels[holding.assetType] ?? holding.assetType;
    byType.set(label, (byType.get(label) ?? 0) + holding.marketValue);
  }
  const allocation: AllocationSlice[] = [...byType.entries()]
    .map(([label, value]) => ({ label, value: round2(value), share: totalValue > 0 ? value / totalValue : 0 }))
    .sort((a, b) => b.value - a.value);

  return { totalValue, holdings, allocation };
}

export async function getGoals(db: QueryExecutor): Promise<GoalView[]> {
  const rows = await db.query<{
    id: string;
    name: string;
    target: number;
    current: number;
    targetDate: string | null;
    category: string;
    status: string;
  }>(
    `SELECT id, name, target_usd AS target, current_usd AS current, target_date::text AS "targetDate",
            category, status
       FROM advisor_goals
      ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, target_date NULLS LAST, name`
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    target: Number(row.target),
    current: Number(row.current),
    targetDate: row.targetDate,
    category: row.category,
    status: row.status,
    progress: row.target > 0 ? Math.max(0, Math.min(1, Number(row.current) / Number(row.target))) : 0
  }));
}

export async function getProfile(db: QueryExecutor): Promise<ProfileView> {
  const rows = await db.query<{
    riskTolerance: string | null;
    investmentHorizon: string | null;
    dependents: number | null;
    taxFilingStatus: string | null;
    notes: string | null;
  }>(
    `SELECT risk_tolerance AS "riskTolerance", investment_horizon AS "investmentHorizon",
            dependents, tax_filing_status AS "taxFilingStatus", notes
       FROM advisor_profile`
  );
  const row = rows[0];
  return {
    riskTolerance: row?.riskTolerance ?? null,
    investmentHorizon: row?.investmentHorizon ?? null,
    dependents: row?.dependents === null || row?.dependents === undefined ? null : Number(row.dependents),
    taxFilingStatus: row?.taxFilingStatus ?? null,
    notes: row?.notes ?? null
  };
}

export interface TransactionFilters {
  fromDate?: string;
  toDate?: string;
  accountId?: string;
  category?: string;
  search?: string;
  limit?: number;
}

export async function getTransactions(db: QueryExecutor, filters: TransactionFilters = {}): Promise<TransactionView[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.fromDate) {
    params.push(filters.fromDate);
    conditions.push("date >= $" + params.length);
  }
  if (filters.toDate) {
    params.push(filters.toDate);
    conditions.push("date <= $" + params.length);
  }
  if (filters.accountId) {
    params.push(filters.accountId);
    conditions.push("account_id = $" + params.length);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push("lower(category) = lower($" + params.length + ")");
  }
  if (filters.search) {
    params.push("%" + filters.search + "%");
    conditions.push("(name ILIKE $" + params.length + " OR COALESCE(merchant_name, '') ILIKE $" + params.length + " OR category ILIKE $" + params.length + ")");
  }
  const limit = Math.min(100, Math.max(1, Math.trunc(filters.limit ?? 20)));
  params.push(limit);
  const limitParam = "$" + params.length;
  const where = conditions.length > 0 ? "WHERE " + conditions.join(" AND ") : "";

  const rows = await db.query<{
    id: string;
    accountId: string;
    accountName: string;
    institutionName: string;
    date: string;
    authorizedDate: string | null;
    name: string;
    merchantName: string | null;
    amount: number;
    category: string;
    pending: boolean;
    note: string | null;
    source: string;
  }>(
    `SELECT id, account_id AS "accountId", account_name AS "accountName", institution_name AS "institutionName",
            date::text AS date, authorized_date::text AS "authorizedDate", name, merchant_name AS "merchantName",
            amount_usd AS amount, category, pending, note, source
       FROM advisor_transactions
       ${where}
      ORDER BY date DESC, created_at DESC, id DESC
      LIMIT ${limitParam}`,
    params
  );

  return rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    accountName: row.accountName,
    institutionName: row.institutionName,
    date: row.date,
    authorizedDate: row.authorizedDate,
    name: row.name,
    merchantName: row.merchantName,
    amount: Number(row.amount),
    category: row.category,
    pending: row.pending,
    note: row.note,
    source: row.source
  }));
}

async function transactionsBetween(db: QueryExecutor, startDate: string, endDate: string): Promise<TransactionView[]> {
  const rows = await db.query<{
    id: string;
    accountId: string;
    accountName: string;
    institutionName: string;
    date: string;
    authorizedDate: string | null;
    name: string;
    merchantName: string | null;
    amount: number;
    category: string;
    pending: boolean;
    note: string | null;
    source: string;
  }>(
    `SELECT id, account_id AS "accountId", account_name AS "accountName", institution_name AS "institutionName",
            date::text AS date, authorized_date::text AS "authorizedDate", name, merchant_name AS "merchantName",
            amount_usd AS amount, category, pending, note, source
       FROM advisor_transactions
      WHERE date >= $1 AND date <= $2
      ORDER BY date DESC, created_at DESC, id DESC`,
    [startDate, endDate]
  );
  return rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    accountName: row.accountName,
    institutionName: row.institutionName,
    date: row.date,
    authorizedDate: row.authorizedDate,
    name: row.name,
    merchantName: row.merchantName,
    amount: Number(row.amount),
    category: row.category,
    pending: row.pending,
    note: row.note,
    source: row.source
  }));
}

export async function getCashFlow(db: QueryExecutor, months = 6, now: Date = new Date()): Promise<CashFlowSummary> {
  const range = monthRange(months, now);
  const transactions = await transactionsBetween(db, range.startDate, range.endDate);
  const buckets = new Map<string, { income: number; spending: number }>();
  for (const month of range.monthKeys) buckets.set(month, { income: 0, spending: 0 });

  for (const tx of transactions) {
    if (isExcludedCategory(tx.category)) continue;
    const bucket = buckets.get(monthKeyOf(tx.date));
    if (!bucket) continue;
    const amount = Number(tx.amount);
    if (amount === 0) continue;
    if (isIncomeCategory(tx.category)) {
      bucket.income += amount;
    } else if (amount > 0) {
      bucket.spending -= amount;
    } else {
      bucket.spending += -amount;
    }
  }

  const monthly: MonthCashFlow[] = range.monthKeys.map((month) => {
    const bucket = buckets.get(month) ?? { income: 0, spending: 0 };
    return {
      month,
      label: monthLabel(month),
      income: round2(bucket.income),
      spending: round2(bucket.spending),
      net: round2(bucket.income - bucket.spending)
    };
  });

  const income = round2(monthly.reduce((sum, m) => sum + m.income, 0));
  const spending = round2(monthly.reduce((sum, m) => sum + m.spending, 0));
  return {
    months: monthly,
    periodStart: range.startDate,
    periodEnd: range.endDate,
    income,
    spending,
    net: round2(income - spending),
    savingsRate: income > 0 ? Math.round(((income - spending) / income) * 10000) / 10000 : null
  };
}

export async function getSpendingByCategory(
  db: QueryExecutor,
  days = 30,
  now: Date = new Date()
): Promise<SpendingSummary> {
  const endDate = todayIso(now);
  const startDate = addDaysIso(endDate, -(Math.max(1, Math.min(366, Math.trunc(days))) - 1));
  const transactions = await transactionsBetween(db, startDate, endDate);
  const totals = new Map<string, number>();
  let total = 0;

  for (const tx of transactions) {
    if (isExcludedCategory(tx.category) || isIncomeCategory(tx.category)) continue;
    const amount = -Number(tx.amount);
    if (amount === 0) continue;
    const category = tx.category.trim() || "Uncategorized";
    totals.set(category, (totals.get(category) ?? 0) + amount);
    total += amount;
  }

  const categories: CategorySpending[] = [...totals.entries()]
    .filter(([, value]) => value > 0)
    .map(([category, amount]) => ({
      category,
      amount: round2(amount),
      share: total > 0 ? amount / total : 0
    }))
    .sort((a, b) => b.amount - a.amount);

  return { periodStart: startDate, periodEnd: endDate, total: round2(total), categories };
}

async function getNetWorthSummary(db: QueryExecutor, accounts: AccountView[]): Promise<NetWorthSummary> {
  const assets = round2(accounts.filter((a) => !a.isLiability).reduce((sum, a) => sum + a.currentBalance, 0));
  const liabilities = round2(accounts.filter((a) => a.isLiability).reduce((sum, a) => sum + a.currentBalance, 0));
  const cash = round2(accounts.filter((a) => !a.isLiability && a.type === "depository").reduce((sum, a) => sum + a.currentBalance, 0));
  const investments = round2(accounts.filter((a) => !a.isLiability && a.type === "investment").reduce((sum, a) => sum + a.currentBalance, 0));

  const snapshotRows = await db.query<{ date: string; assets: number; liabilities: number }>(
    `SELECT snapshot_date::text AS date,
            SUM(CASE WHEN is_liability THEN 0::double precision ELSE balance_usd END) AS assets,
            SUM(CASE WHEN is_liability THEN balance_usd ELSE 0::double precision END) AS liabilities
       FROM advisor_balance_snapshots
      GROUP BY snapshot_date
      ORDER BY snapshot_date ASC`
  );

  let trend: NetWorthPoint[] = snapshotRows.map((row) => {
    const a = round2(Number(row.assets));
    const l = round2(Number(row.liabilities));
    return { date: row.date, assets: a, liabilities: l, netWorth: round2(a - l) };
  });

  if (trend.length === 0) {
    trend = [{ date: todayIso(), assets, liabilities, netWorth: round2(assets - liabilities) }];
  }

  return {
    netWorth: round2(assets - liabilities),
    assets,
    liabilities,
    cash,
    investments,
    debt: liabilities,
    trend: trend.slice(-12)
  };
}

async function getDataMode(db: QueryExecutor): Promise<{ dataMode: DataMode; lastSyncedAt: string | null }> {
  const rows = await db.query<{ provider: string }>("SELECT DISTINCT provider FROM advisor_connections");
  if (rows.length === 0) return { dataMode: "empty", lastSyncedAt: null };
  const providers = new Set(rows.map((row) => row.provider));
  let dataMode: DataMode;
  if (providers.size === 1 && providers.has("demo")) dataMode = "demo";
  else if (providers.size === 1 && providers.has("manual")) dataMode = "manual";
  else if ([...providers].every((p) => p === "plaid" || p === "snaptrade")) dataMode = "live";
  else dataMode = "mixed";

  const latestRows = await db.query<{ latest: string | null }>(
    `SELECT ${tsSelect("MAX(last_synced_at)")} AS latest FROM advisor_connections`
  );
  return { dataMode, lastSyncedAt: latestRows[0]?.latest ?? null };
}

export interface OverviewOptions {
  cashFlowMonths?: number;
  spendingDays?: number;
  now?: Date;
}

export async function getOverview(db: QueryExecutor, options: OverviewOptions = {}): Promise<OverviewResponse> {
  const now = options.now ?? new Date();
  const accounts = await getAccounts(db);
  const netWorth = await getNetWorthSummary(db, accounts);
  const cashFlow = await getCashFlow(db, options.cashFlowMonths ?? 6, now);
  const spending = await getSpendingByCategory(db, options.spendingDays ?? 30, now);
  const recentTransactions = await getTransactions(db, { limit: 8 });
  const goals = await getGoals(db);
  const investments = await getHoldings(db);
  const profile = await getProfile(db);
  const mode = await getDataMode(db);

  return {
    asOf: todayIso(now),
    dataMode: mode.dataMode,
    lastSyncedAt: mode.lastSyncedAt,
    netWorth,
    cashFlow,
    spending: {
      ...spending,
      categories: spending.categories.slice(0, 8)
    },
    recentTransactions,
    goals,
    accounts,
    investments: {
      totalValue: investments.totalValue,
      holdings: [],
      allocation: investments.allocation
    },
    profile
  };
}
