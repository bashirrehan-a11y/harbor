import type { PlaidReadProduct } from "./client.ts";

export interface PlaidTarget {
  key: "truist" | "chase" | "citi" | "bofa" | "etrade";
  label: string;
  searchQuery: string;
  products: PlaidReadProduct[];
  productDescription: string;
}

/**
 * The only Plaid targets Harbor offers. Every target is resolved through Plaid
 * institutions/search and must resolve to an institution with oauth === true
 * before a Link token is created.
 */
export const PLAID_TARGETS: PlaidTarget[] = [
  {
    key: "truist",
    label: "Truist",
    searchQuery: "Truist",
    products: ["transactions"],
    productDescription: "Checking and savings transactions and balances"
  },
  {
    key: "chase",
    label: "Chase",
    searchQuery: "Chase",
    products: ["transactions"],
    productDescription: "Bank and credit-card transactions and balances"
  },
  {
    key: "citi",
    label: "Citi (Costco card)",
    searchQuery: "Citi",
    products: ["transactions"],
    productDescription: "Citi credit-card transactions and balances"
  },
  {
    key: "bofa",
    label: "Bank of America",
    searchQuery: "Bank of America",
    products: ["transactions"],
    productDescription: "Checking/savings transactions and balances"
  },
  {
    key: "etrade",
    label: "E*TRADE",
    searchQuery: "E*TRADE",
    products: ["investments"],
    productDescription: "Brokerage holdings and balances (read-only Investments)"
  }
];

export function findPlaidTarget(key: string): PlaidTarget | null {
  return PLAID_TARGETS.find((target) => target.key === key) ?? null;
}
