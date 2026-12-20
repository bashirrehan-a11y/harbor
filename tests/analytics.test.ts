import { test } from "node:test";
import assert from "node:assert/strict";
import { FIXED_NOW, openTestDb } from "./helpers.ts";
import { getAccounts, getCashFlow, getHoldings, getOverview, getSpendingByCategory, getTransactions } from "../src/core/analytics.ts";

test("demo seed produces a coherent overview at the fixed test date", async () => {
  const db = await openTestDb();
  try {
    const overview = await getOverview(db, { now: FIXED_NOW });
    assert.equal(overview.dataMode, "demo");
    assert.equal(overview.accounts.length, 7);
    assert.equal(overview.netWorth.assets, 186656.65);
    assert.equal(overview.netWorth.liabilities, 2830.42);
    assert.equal(overview.netWorth.netWorth, 183826.23);
    assert.equal(overview.netWorth.cash, 26946.45);
    assert.equal(overview.netWorth.investments, 159710.2);
    assert.equal(overview.cashFlow.income, 50260);
    assert.equal(overview.cashFlow.spending, 28338.57);
    assert.equal(overview.cashFlow.savingsRate, 0.4362);
    assert.equal(overview.cashFlow.months.length, 6);
    assert.equal(overview.spending.total, 4540.31);
    assert.equal(overview.spending.categories[0]?.category, "Housing");
    assert.equal(overview.spending.categories[0]?.amount, 2450);
    assert.equal(overview.goals.length, 3);
    assert.equal(overview.recentTransactions.length, 8);
    assert.equal(overview.investments.totalValue, 159710.2);
    assert.equal(overview.investments.holdings.length, 0);
    assert.ok(overview.lastSyncedAt);
    assert.equal(overview.asOf, "2026-12-19");
    assert.ok(overview.netWorth.trend.length >= 6);
  } finally {
    await db.close();
  }
});

test("cash flow excludes transfers, card payments, and investment contributions", async () => {
  const db = await openTestDb();
  try {
    const tx = await getTransactions(db, { search: "Transfer to savings", limit: 10 });
    assert.ok(tx.length > 0);
    const cashFlow = await getCashFlow(db, 1, FIXED_NOW);
    const december = cashFlow.months[0];
    assert.ok(december);
    // December 2026: income 8300 (payroll), spending excludes the internal transfer,
    // and savings rate stays positive.
    assert.equal(cashFlow.income, 8300);
    assert.ok(cashFlow.spending > 0);
    assert.ok(cashFlow.spending < 5000);
    assert.ok((cashFlow.savingsRate ?? 0) > 0.4);
    const spending = await getSpendingByCategory(db, 30, FIXED_NOW);
    assert.ok(spending.categories.every((c) => c.category !== "Transfer" && c.category !== "Credit Card Payment" && c.category !== "Investment Contribution"));
  } finally {
    await db.close();
  }
});

test("account, holding, and transaction queries return safe display values", async () => {
  const db = await openTestDb();
  try {
    const accounts = await getAccounts(db);
    assert.ok(accounts.every((account) => account.mask === null || /^\d{4}$/.test(account.mask)));
    assert.equal(accounts.find((a) => a.name === "Chase Sapphire Preferred")?.isLiability, true);
    assert.equal(accounts.find((a) => a.name === "Fidelity Brokerage")?.currentBalance, 117400);
    const holdings = await getHoldings(db);
    assert.equal(holdings.holdings.length, 6);
    assert.equal(holdings.totalValue, 159710.2);
    assert.deepEqual(holdings.allocation.map((a) => a.label), ["Mutual funds", "ETFs", "Bonds", "Stocks"]);
    const tx = await getTransactions(db, { category: "groceries", limit: 5 });
    assert.ok(tx.length > 0);
    assert.ok(tx.every((item) => item.category === "Groceries"));
  } finally {
    await db.close();
  }
});
