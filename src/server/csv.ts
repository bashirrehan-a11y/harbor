import { createHash, randomUUID } from "node:crypto";
import { parse } from "csv-parse/sync";
import type { Db, QueryExecutor } from "./db.ts";

export interface CsvTransactionRow {
  date: string;
  description: string;
  amountCents: number;
  category: string;
  merchant: string | null;
}

export interface CsvParseResult {
  rows: CsvTransactionRow[];
  skippedEmptyRows: number;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  rows: number;
}

const MAX_ROWS = 5000;

function normalizeHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

const HEADER_ALIASES: Record<string, string> = {
  date: "date",
  "transaction date": "date",
  "posted date": "date",
  "post date": "date",
  description: "description",
  name: "description",
  payee: "description",
  memo: "description",
  amount: "amount",
  category: "category",
  merchant: "merchant",
  "merchant name": "merchant"
};

function findColumn(headers: string[], names: string[]): number {
  for (const name of names) {
    const index = headers.indexOf(name);
    if (index >= 0) return index;
  }
  return -1;
}

function isValidDateParts(year: number, month: number, day: number): boolean {
  const d = new Date(year, month - 1, day, 12);
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day;
}

export function parseDateToIso(raw: string): string | null {
  const value = raw.trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(value);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (!isValidDateParts(year, month, day)) return null;
    return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    const year = Number(match[3]);
    if (!isValidDateParts(year, month, day)) return null;
    return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }
  return null;
}

export function parseDollarToCents(raw: string | number): number | null {
  let value: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    value = raw.toString();
  } else {
    value = raw.trim();
  }
  if (value === "") return null;
  let negative = false;
  if (value.startsWith("(") && value.endsWith(")")) {
    negative = true;
    value = value.slice(1, -1).trim();
  }
  value = value.replace(/[$,\s]/g, "");
  if (value.startsWith("-")) {
    negative = !negative;
    value = value.slice(1);
  } else if (value.startsWith("+")) {
    value = value.slice(1);
  }
  if (!/^\d+(\.\d{1,4})?$/.test(value)) return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const cents = Math.round(parsed * 100) * (negative ? -1 : 1);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

export function parseTransactionsCsv(csv: string): CsvParseResult {
  if (typeof csv !== "string" || csv.trim() === "") {
    throw new Error("CSV is empty");
  }
  let records: string[][];
  try {
    records = parse(csv, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      relax_column_count: true
    }) as string[][];
  } catch (error) {
    throw new Error("Could not parse CSV: " + (error instanceof Error ? error.message : "invalid file"));
  }
  if (records.length < 2) throw new Error("CSV must include a header row and at least one transaction");
  const header = records[0] ?? [];
  const normalized = header.map(normalizeHeader);
  const mapped = normalized.map((name) => HEADER_ALIASES[name] ?? "");
  const dateIdx = findColumn(mapped, ["date"]);
  const descriptionIdx = findColumn(mapped, ["description"]);
  const amountIdx = findColumn(mapped, ["amount"]);
  const categoryIdx = findColumn(mapped, ["category"]);
  const merchantIdx = findColumn(mapped, ["merchant"]);
  if (dateIdx < 0 || descriptionIdx < 0 || amountIdx < 0) {
    throw new Error("CSV must include date, description, and amount columns");
  }
  if (records.length - 1 > MAX_ROWS) {
    throw new Error("CSV has too many rows (maximum " + MAX_ROWS + ")");
  }

  const rows: CsvTransactionRow[] = [];
  let skipped = 0;
  for (let i = 1; i < records.length; i += 1) {
    const record = records[i] ?? [];
    const lineNumber = i + 1;
    if (record.every((cell) => cell.trim() === "")) {
      skipped += 1;
      continue;
    }
    const date = parseDateToIso(record[dateIdx] ?? "");
    if (!date) throw new Error("Row " + lineNumber + ": date must be YYYY-MM-DD or MM/DD/YYYY");
    const description = (record[descriptionIdx] ?? "").trim();
    if (!description) throw new Error("Row " + lineNumber + ": description is required");
    const amountCents = parseDollarToCents(record[amountIdx] ?? "");
    if (amountCents === null) throw new Error("Row " + lineNumber + ": amount is not a valid dollar amount");
    const rawCategory = categoryIdx >= 0 ? (record[categoryIdx] ?? "").trim() : "";
    const category = rawCategory === "" ? "Uncategorized" : rawCategory.slice(0, 80);
    const rawMerchant = merchantIdx >= 0 ? (record[merchantIdx] ?? "").trim() : "";
    rows.push({
      date,
      description: description.slice(0, 200),
      amountCents,
      category,
      merchant: rawMerchant === "" ? null : rawMerchant.slice(0, 120)
    });
  }
  if (rows.length === 0) throw new Error("CSV has no non-empty transaction rows");
  return { rows, skippedEmptyRows: skipped };
}

export class ImportError extends Error {}

function manualTransactionId(accountId: string, row: CsvTransactionRow): string {
  return createHash("sha256")
    .update([accountId, row.date, row.description, row.amountCents, row.category, row.merchant ?? ""].join("|"))
    .digest("hex");
}

export async function importTransactionsCsv(
  db: Db,
  accountId: string,
  csv: string
): Promise<ImportResult> {
  const accountRows = await db.query<{ id: string; provider: string }>(
    `SELECT a.id, c.provider
       FROM accounts a JOIN connections c ON c.id = a.connection_id
      WHERE a.id = $1`,
    [accountId]
  );
  const account = accountRows[0];
  if (!account) throw new ImportError("Account not found");
  if (account.provider !== "manual") {
    throw new ImportError("Transactions can only be imported into manual accounts");
  }

  const parsed = parseTransactionsCsv(csv);
  let imported = 0;

  await db.transaction(async (tx) => {
    for (const row of parsed.rows) {
      const digest = manualTransactionId(accountId, row);
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO transactions (id, account_id, provider_transaction_id, date, name, merchant_name, amount_cents, category, source)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, 'manual')
         ON CONFLICT DO NOTHING
         RETURNING id`,
        ["txn_manual_" + randomUUID(), accountId, "manual:" + digest, row.date, row.description, row.merchant, row.amountCents, row.category]
      );
      if (inserted.length > 0) imported += 1;
    }
  });

  return { imported, skipped: parsed.rows.length - imported, rows: parsed.rows.length };
}
