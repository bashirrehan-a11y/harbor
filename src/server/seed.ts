import type { Db } from "./db.ts";
import { monthRange, todayIso } from "../core/analytics.ts";

export const DEMO_USER_ID = "user_demo";
export const DEMO_USER_EMAIL = "demo@harbor.local";
export const DEMO_USER_NAME = "Alex Morgan";

export const DEMO_ACCOUNT_IDS = {
  chaseChecking: "acct_demo_chase_checking",
  boaSavings: "acct_demo_boa_savings",
  truistChecking: "acct_demo_truist_checking",
  chaseSapphire: "acct_demo_chase_sapphire",
  citiCostco: "acct_demo_citi_costco",
  etradeBrokerage: "acct_demo_etrade_brokerage",
  fidelityBrokerage: "acct_demo_fidelity_brokerage"
} as const;

const cents = (dollars: number): number => Math.round(dollars * 100);

function wiggle(base: number, monthIndex: number, seed: number, step = 5): number {
  const offset = ((monthIndex * 37 + seed * 61) % 5) - 2;
  return base + offset * step;
}

function localIsoDate(year: number, month: number, day: number): string {
  return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

function dateParts(monthKey: string): { year: number; month: number } {
  return { year: Number(monthKey.slice(0, 4)), month: Number(monthKey.slice(5, 7)) };
}

function lastDayOfMonth(monthKey: string): string {
  const { year, month } = dateParts(monthKey);
  const day = new Date(year, month, 0, 12).getDate();
  return localIsoDate(year, month, day);
}

interface SeedAccount {
  id: string;
  connectionId: string;
  name: string;
  officialName: string;
  type: "depository" | "credit" | "investment";
  subtype: string;
  mask: string;
  currentCents: number;
  availableCents: number | null;
  isLiability: boolean;
  snapshotHistory: (monthsAgo: number) => number;
}

interface SeedTransaction {
  accountId: string;
  date: string;
  name: string;
  merchantName: string | null;
  amountCents: number;
  category: string;
}

function buildTransactions(now: Date): SeedTransaction[] {
  const today = todayIso(now);
  const { monthKeys } = monthRange(6, now);
  const transactions: SeedTransaction[] = [];

  const push = (
    accountId: string,
    monthKey: string,
    day: number,
    name: string,
    category: string,
    amountDollars: number,
    merchantName?: string
  ): void => {
    const { year, month } = dateParts(monthKey);
    const daysInMonth = new Date(year, month, 0, 12).getDate();
    const safeDay = Math.min(day, daysInMonth);
    const date = localIsoDate(year, month, safeDay);
    if (date > today) return;
    transactions.push({
      accountId,
      date,
      name,
      merchantName: merchantName ?? null,
      amountCents: cents(amountDollars),
      category
    });
  };

  monthKeys.forEach((monthKey, monthIndex) => {
    const { month } = dateParts(monthKey);
    const monthsAgo = monthKeys.length - 1 - monthIndex;

    // Income
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 1, "ACME Corp payroll", "Payroll", 4150, "ACME Corp");
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 15, "ACME Corp payroll", "Payroll", 4150, "ACME Corp");

    // Primary checking: housing, internal transfers, card payments
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 2, "Maple Court Apartments", "Housing", -2450, "Maple Court");
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 3, "Transfer to Truist Checking", "Transfer", -1000);
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 12, "Payment to Chase Sapphire", "Credit Card Payment", -1650, "Chase");
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 16, "Transfer to savings", "Transfer", -500);
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 20, "Transfer to E*TRADE", "Investment Contribution", -750, "E*TRADE");
    push(DEMO_ACCOUNT_IDS.chaseChecking, monthKey, 22, "Payment to Citi Costco card", "Credit Card Payment", -900, "Citi");

    // Truist checking: household bills
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 3, "Transfer from Chase Checking", "Transfer", 1000);
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 6, "City Electric", "Utilities", -wiggle(96, monthIndex, 1, 4), "City Electric");
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 8, "Fiber Internet", "Utilities", -75, "Fiber Internet");
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 9, "Municipal Water", "Utilities", -58, "Municipal Water");
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 10, "Auto insurance", "Insurance", -148, "Auto Insurance");
    push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 15, "Mobile phone", "Utilities", -85, "Mobile Phone");
    if (monthIndex === 2) {
      push(DEMO_ACCOUNT_IDS.truistChecking, monthKey, 14, "Harbor Home Repair", "Home", -310, "Harbor Home Repair");
    }

    // BofA savings: savings transfer and interest
    push(DEMO_ACCOUNT_IDS.boaSavings, monthKey, 16, "Transfer from Chase Checking", "Transfer", 500);
    push(DEMO_ACCOUNT_IDS.boaSavings, monthKey, 28, "Interest payment", "Interest", wiggle(38, monthIndex, 2, 1), "Bank of America");

    // Chase Sapphire: daily spending, subscriptions, travel, occasional larger items
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 4, "Morning ritual coffee", "Dining", -32, "Morning Ritual Coffee");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 5, "Whole Foods Market", "Groceries", -wiggle(85, monthIndex, 3, 6), "Whole Foods");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 7, "Netflix", "Subscriptions", -22.99, "Netflix");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 8, "CVS Pharmacy", "Health", -28.4, "CVS");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 11, "Harvest Table", "Dining", -wiggle(68, monthIndex, 4, 5), "Harvest Table");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 12, "Payment received - thank you", "Credit Card Payment", 1650, "Chase");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 14, "Spotify", "Subscriptions", -11.99, "Spotify");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 17, "Nopa", "Dining", -45, "Nopa");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 18, "Amazon Prime", "Subscriptions", -14.99, "Amazon");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 19, "Whole Foods Market", "Groceries", -110, "Whole Foods");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 20, "Target", "Shopping", -54.3, "Target");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 21, "iCloud+", "Subscriptions", -2.99, "Apple");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 22, "AMC Theatres", "Entertainment", -31.5, "AMC");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 23, "Amazon", "Shopping", -131.5, "Amazon");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 25, "Sweetgreen", "Dining", -27, "Sweetgreen");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 26, "Trader Joe's", "Groceries", -46, "Trader Joe's");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 28, "Local Thai", "Dining", -54, "Local Thai");
    push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 6, "Amazon", "Shopping", -64.2, "Amazon");

    const travel: { name: string; amount: number; merchant: string }[] = [
      { name: "Delta Air Lines", amount: 240, merchant: "Delta" },
      { name: "Airbnb", amount: 315, merchant: "Airbnb" },
      { name: "Hertz", amount: 95, merchant: "Hertz" },
      { name: "Delta Air Lines", amount: 180, merchant: "Delta" },
      { name: "Airbnb", amount: 280, merchant: "Airbnb" },
      { name: "Amtrak", amount: 78, merchant: "Amtrak" }
    ];
    const trip = travel[monthIndex % travel.length];
    if (trip) push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 13, trip.name, "Travel", -trip.amount, trip.merchant);

    if (monthIndex === 2) {
      push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 15, "Mazda service center", "Auto", -420, "Mazda");
    }
    if (monthIndex === 4) {
      push(DEMO_ACCOUNT_IDS.chaseSapphire, monthKey, 9, "Live Nation", "Entertainment", -95, "Live Nation");
    }

    // Citi Costco card: warehouse club and gas
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 4, "Costco Wholesale", "Groceries", -wiggle(260, monthIndex, 5, 10), "Costco");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 7, "Costco Gas", "Gas", -54, "Costco Gas");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 12, "Costco Wholesale", "Shopping", -88.45, "Costco");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 18, "Costco Wholesale", "Groceries", -185, "Costco");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 21, "Costco Gas", "Gas", -49, "Costco Gas");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 22, "Payment received - thank you", "Credit Card Payment", 900, "Citi");
    push(DEMO_ACCOUNT_IDS.citiCostco, monthKey, 27, "Costco Wholesale", "Groceries", -92, "Costco");

    // Investment accounts: contributions and quarterly dividends (all excluded from cash-flow spending)
    push(DEMO_ACCOUNT_IDS.etradeBrokerage, monthKey, 20, "Contribution from Chase Checking", "Investment Contribution", 750);
    push(DEMO_ACCOUNT_IDS.fidelityBrokerage, monthKey, 15, "401(k) employee + employer contribution", "Investment Contribution", 875);
    if (month === 9 || month === 12) {
      push(DEMO_ACCOUNT_IDS.etradeBrokerage, monthKey, 24, "VTI quarterly dividend", "Dividends", 85, "Vanguard");
      push(DEMO_ACCOUNT_IDS.etradeBrokerage, monthKey, 24, "VXUS quarterly dividend", "Dividends", 45, "Vanguard");
      push(DEMO_ACCOUNT_IDS.fidelityBrokerage, monthKey, 25, "FXAIX dividend", "Dividends", 140, "Fidelity");
    }
  });

  return transactions;
}

export async function seedDemoData(db: Db, options: { now?: Date } = {}): Promise<boolean> {
  const now = options.now ?? new Date();
  const existing = await db.query<{ id: string }>("SELECT id FROM connections WHERE provider = 'demo' LIMIT 1");
  if (existing.length > 0) return false;

  const lastSynced = new Date(now.getTime() - 4 * 60 * 1000).toISOString();
  const accountRows: SeedAccount[] = [
    {
      id: DEMO_ACCOUNT_IDS.chaseChecking,
      connectionId: "con_demo_chase",
      name: "Chase Total Checking",
      officialName: "CHASE TOTAL CHECKING",
      type: "depository",
      subtype: "checking",
      mask: "4821",
      currentCents: cents(8420.55),
      availableCents: cents(8370.55),
      isLiability: false,
      snapshotHistory: (monthsAgo) => cents(8420.55) - cents(950) * monthsAgo
    },
    {
      id: DEMO_ACCOUNT_IDS.boaSavings,
      connectionId: "con_demo_bofa",
      name: "Advantage Savings",
      officialName: "BANK OF AMERICA ADVANTAGE SAVINGS",
      type: "depository",
      subtype: "savings",
      mask: "7710",
      currentCents: cents(15250),
      availableCents: cents(15250),
      isLiability: false,
      snapshotHistory: (monthsAgo) => cents(15250) - cents(500) * monthsAgo
    },
    {
      id: DEMO_ACCOUNT_IDS.truistChecking,
      connectionId: "con_demo_truist",
      name: "Truist Checking",
      officialName: "TRUIST CHECKING",
      type: "depository",
      subtype: "checking",
      mask: "3094",
      currentCents: cents(3275.9),
      availableCents: cents(3225.9),
      isLiability: false,
      snapshotHistory: (monthsAgo) => cents(3275.9) - cents(500) * monthsAgo
    },
    {
      id: DEMO_ACCOUNT_IDS.chaseSapphire,
      connectionId: "con_demo_chase",
      name: "Chase Sapphire Preferred",
      officialName: "CHASE SAPPHIRE PREFERRED",
      type: "credit",
      subtype: "credit_card",
      mask: "1137",
      currentCents: cents(2146.3),
      availableCents: cents(12853.7),
      isLiability: true,
      snapshotHistory: (monthsAgo) => Math.round(cents(2146.3) * [1, 1.03, 0.88, 1.08, 0.92, 1.15][monthsAgo]!)
    },
    {
      id: DEMO_ACCOUNT_IDS.citiCostco,
      connectionId: "con_demo_citi",
      name: "Citi Costco Anywhere Visa",
      officialName: "CITI COSTCO ANYWHERE VISA",
      type: "credit",
      subtype: "credit_card",
      mask: "6620",
      currentCents: cents(684.12),
      availableCents: cents(9315.88),
      isLiability: true,
      snapshotHistory: (monthsAgo) => Math.round(cents(684.12) * [1, 0.92, 1.17, 0.85, 1.1, 1.24][monthsAgo]!)
    },
    {
      id: DEMO_ACCOUNT_IDS.etradeBrokerage,
      connectionId: "con_demo_etrade",
      name: "E*TRADE Brokerage",
      officialName: "E*TRADE SECURITIES BROKERAGE",
      type: "investment",
      subtype: "brokerage",
      mask: "8842",
      currentCents: cents(42310.2),
      availableCents: null,
      isLiability: false,
      snapshotHistory: (monthsAgo) => Math.round(cents(42310.2) * (1 - 0.012 * monthsAgo))
    },
    {
      id: DEMO_ACCOUNT_IDS.fidelityBrokerage,
      connectionId: "con_demo_fidelity",
      name: "Fidelity Brokerage",
      officialName: "FIDELITY BROKERAGE ACCOUNT",
      type: "investment",
      subtype: "brokerage",
      mask: "1509",
      currentCents: cents(117400),
      availableCents: null,
      isLiability: false,
      snapshotHistory: (monthsAgo) => Math.round(cents(117400) * (1 - 0.009 * monthsAgo))
    }
  ];

  const transactions = buildTransactions(now);

  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO users (id, oidc_subject, email, display_name)
       VALUES ($1, 'dev:local', $2, $3)
       ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, updated_at = now()`,
      [DEMO_USER_ID, DEMO_USER_EMAIL, DEMO_USER_NAME]
    );

    const connectionRows = [
      { id: "con_demo_chase", name: "Chase", products: "transactions,balance,liabilities" },
      { id: "con_demo_bofa", name: "Bank of America", products: "transactions,balance" },
      { id: "con_demo_citi", name: "Citi", products: "transactions,balance,liabilities" },
      { id: "con_demo_truist", name: "Truist", products: "transactions,balance" },
      { id: "con_demo_etrade", name: "E*TRADE", products: "investments,balance" },
      { id: "con_demo_fidelity", name: "Fidelity Investments", products: "investments,balance" }
    ];
    for (const [index, c] of connectionRows.entries()) {
      await tx.query(
        `INSERT INTO connections (id, institution_name, provider, auth_method, read_only, status, products, last_synced_at)
         VALUES ($1, $2, 'demo', 'demo', true, 'connected', $3, $4::timestamptz)`,
        [c.id, c.name, c.products, new Date(now.getTime() - (4 + index) * 60 * 1000).toISOString()]
      );
    }

    for (const account of accountRows) {
      await tx.query(
        `INSERT INTO accounts (id, connection_id, name, official_name, type, subtype, mask, current_balance_cents, available_balance_cents, is_liability)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          account.id,
          account.connectionId,
          account.name,
          account.officialName,
          account.type,
          account.subtype,
          account.mask,
          account.currentCents,
          account.availableCents,
          account.isLiability
        ]
      );
    }

    const securities = [
      { id: "sec_demo_vti", ticker: "VTI", name: "Vanguard Total Stock Market ETF", type: "etf" },
      { id: "sec_demo_vxus", ticker: "VXUS", name: "Vanguard Total International Stock ETF", type: "etf" },
      { id: "sec_demo_aapl", ticker: "AAPL", name: "Apple Inc.", type: "equity" },
      { id: "sec_demo_fxaix", ticker: "FXAIX", name: "Fidelity 500 Index Fund", type: "mutual_fund" },
      { id: "sec_demo_ftihx", ticker: "FTIHX", name: "Fidelity Total International Index Fund", type: "mutual_fund" },
      { id: "sec_demo_bnd", ticker: "BND", name: "Vanguard Total Bond Market ETF", type: "bond" }
    ];
    for (const s of securities) {
      await tx.query(
        "INSERT INTO securities (id, ticker, name, asset_type) VALUES ($1, $2, $3, $4)",
        [s.id, s.ticker, s.name, s.type]
      );
    }

    const holdings = [
      { accountId: DEMO_ACCOUNT_IDS.etradeBrokerage, securityId: "sec_demo_vti", qty: 120, price: 290.5, value: 34860, cost: 25000 },
      { accountId: DEMO_ACCOUNT_IDS.etradeBrokerage, securityId: "sec_demo_vxus", qty: 80, price: 62.25, value: 4980, cost: 4000 },
      { accountId: DEMO_ACCOUNT_IDS.etradeBrokerage, securityId: "sec_demo_aapl", qty: 10, price: 247.02, value: 2470.2, cost: 1800 },
      { accountId: DEMO_ACCOUNT_IDS.fidelityBrokerage, securityId: "sec_demo_fxaix", qty: 400, price: 205, value: 82000, cost: 65000 },
      { accountId: DEMO_ACCOUNT_IDS.fidelityBrokerage, securityId: "sec_demo_ftihx", qty: 900, price: 15, value: 13500, cost: 12000 },
      { accountId: DEMO_ACCOUNT_IDS.fidelityBrokerage, securityId: "sec_demo_bnd", qty: 300, price: 73, value: 21900, cost: 23500 }
    ];
    for (const h of holdings) {
      await tx.query(
        `INSERT INTO holdings (account_id, security_id, quantity, price_cents, market_value_cents, cost_basis_cents, as_of_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7::date)`,
        [h.accountId, h.securityId, h.qty, cents(h.price), cents(h.value), cents(h.cost), todayIso(now)]
      );
    }

    const { monthKeys } = monthRange(6, now);
    for (const [monthIndex, monthKey] of monthKeys.entries()) {
      const monthsAgo = monthKeys.length - 1 - monthIndex;
      const isCurrentMonth = monthsAgo === 0;
      const snapshotDate = isCurrentMonth ? todayIso(now) : lastDayOfMonth(monthKey);
      for (const account of accountRows) {
        const balanceCents = account.snapshotHistory(monthsAgo);
        await tx.query(
          `INSERT INTO balance_snapshots (account_id, snapshot_date, balance_cents)
           VALUES ($1, $2::date, $3)
           ON CONFLICT (account_id, snapshot_date) DO UPDATE SET balance_cents = EXCLUDED.balance_cents`,
          [account.id, snapshotDate, balanceCents]
        );
      }
    }

    for (const [index, t] of transactions.entries()) {
      const id = "txn_demo_" + index.toString(36).padStart(5, "0");
      await tx.query(
        `INSERT INTO transactions (id, account_id, date, name, merchant_name, amount_cents, category, source)
         VALUES ($1, $2, $3::date, $4, $5, $6, $7, 'demo')`,
        [id, t.accountId, t.date, t.name, t.merchantName, t.amountCents, t.category]
      );
    }

    await tx.query(
      `UPDATE financial_profile
          SET risk_tolerance = 'moderate', investment_horizon = '15+ years', dependents = 0,
              tax_filing_status = 'single', notes = 'Prefers simple index funds; building the emergency fund before adding risk.'
        WHERE id = 1`
    );

    const goals = [
      { id: "goal_demo_emergency", name: "Emergency fund", target: 30000, current: 15250, date: "2027-12-31", category: "emergency_fund" },
      { id: "goal_demo_home", name: "Home down payment", target: 60000, current: 12000, date: "2028-06-30", category: "home" },
      { id: "goal_demo_trip", name: "Japan trip", target: 5000, current: 2200, date: "2027-09-30", category: "travel" }
    ];
    for (const g of goals) {
      await tx.query(
        `INSERT INTO goals (id, name, target_cents, current_cents, target_date, category)
         VALUES ($1, $2, $3, $4, $5::date, $6)`,
        [g.id, g.name, cents(g.target), cents(g.current), g.date, g.category]
      );
    }

    await tx.query(
      "INSERT INTO audit_events (user_id, action, target_type, metadata) VALUES ($1, 'demo.seeded', 'system', $2::jsonb)",
      [DEMO_USER_ID, JSON.stringify({ accounts: accountRows.length, transactions: transactions.length, note: "Synthetic demo data only" })]
    );
  });

  return true;
}

export function demoUser(now: Date = new Date()): { id: string; email: string; displayName: string; createdAt: string } {
  return {
    id: DEMO_USER_ID,
    email: DEMO_USER_EMAIL,
    displayName: DEMO_USER_NAME,
    createdAt: now.toISOString()
  };
}
