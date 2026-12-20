import type { AccountType } from "../../shared/types.ts";

export interface MappedAccountType {
  type: AccountType;
  subtype: string | null;
  isLiability: boolean;
}

export function mapPlaidAccountType(type: string | null, subtype: string | null): MappedAccountType {
  const normalizedType = (type ?? "other").toLowerCase();
  const normalizedSubtype = subtype ? subtype.toLowerCase().replace(/\s+/g, "_") : null;
  let mapped: AccountType = "other";
  if (normalizedType === "depository" || normalizedType === "credit" || normalizedType === "investment" || normalizedType === "loan") {
    mapped = normalizedType;
  }
  return { type: mapped, subtype: normalizedSubtype, isLiability: mapped === "credit" || mapped === "loan" };
}

export function toCents(value: number | null | undefined): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * 100);
}

export function mapPlaidSecurityType(type: string | null | undefined): "equity" | "etf" | "mutual_fund" | "bond" | "cash" | "other" {
  const normalized = (type ?? "").toLowerCase();
  if (normalized === "equity") return "equity";
  if (normalized === "etf") return "etf";
  if (normalized === "mutual fund") return "mutual_fund";
  if (normalized === "fixed income" || normalized === "bond") return "bond";
  if (normalized === "cash") return "cash";
  return "other";
}

/**
 * Translate Plaid's Personal Finance Category taxonomy into the small set of
 * display/aggregation categories Harbor uses. The exclusions and income
 * categories are kept in sync with src/core/analytics.ts.
 */
export function mapPlaidCategory(primary: string | null | undefined, detailed: string | null | undefined): string {
  const p = (primary ?? "").toUpperCase();
  const d = (detailed ?? "").toUpperCase();

  if (d === "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT") return "Credit Card Payment";
  if (p === "LOAN_PAYMENTS") return "Loan Payment";
  if (d.includes("INVESTMENT_CONTRIBUTIONS") || (p === "TRANSFER_OUT" && d.includes("INVESTMENT"))) return "Investment Contribution";
  if (p === "TRANSFER_IN" || p === "TRANSFER_OUT") return "Transfer";

  if (p === "INCOME") {
    if (d.includes("WAGES") || d.includes("PAYROLL")) return "Payroll";
    if (d.includes("INTEREST")) return "Interest";
    if (d.includes("DIVIDEND")) return "Dividends";
    return "Income";
  }
  if (p === "FOOD_AND_DRINK") return d.includes("GROCERIES") ? "Groceries" : "Dining";
  if (p === "RENT_AND_UTILITIES") return d.includes("RENT") ? "Housing" : "Utilities";
  if (p === "TRANSPORTATION") return d.includes("GAS") ? "Gas" : "Transportation";
  if (p === "GENERAL_MERCHANDISE") return "Shopping";
  if (p === "ENTERTAINMENT") return "Entertainment";
  if (p === "HEALTHCARE") return "Health";
  if (p === "TRAVEL") return "Travel";
  if (p === "HOME_IMPROVEMENT") return "Home";
  if (p === "GENERAL_SERVICES") {
    if (d.includes("INSURANCE")) return "Insurance";
    if (d.includes("AUTOMOTIVE")) return "Auto";
    return "Services";
  }
  if (p === "PERSONAL_FINANCE") return "Financial";
  if (p === "BANK_FEES") return "Fees";
  if (p === "GOVERNMENT_AND_NON_PROFIT") return "Government";
  if (p === "EDUCATION") return "Education";
  return "Uncategorized";
}
