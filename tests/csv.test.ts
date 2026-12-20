import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDateToIso, parseDollarToCents, parseTransactionsCsv } from "../src/server/csv.ts";

test("CSV parser accepts expected headers, dates, and signed dollar amounts", () => {
  const csv = [
    "Date,Description,Amount,Category",
    "2026-12-01,Paycheck,2500.00,Payroll",
    "12/02/2026,Trader Joes,-84.32,Groceries",
    '2026-12-03,Rent,"($1,200.00)",Housing'
  ].join("\n");
  const result = parseTransactionsCsv(csv);
  assert.equal(result.rows.length, 3);
  assert.equal(result.rows[0]?.date, "2026-12-01");
  assert.equal(result.rows[0]?.amountCents, 250000);
  assert.equal(result.rows[1]?.description, "Trader Joes");
  assert.equal(result.rows[1]?.date, "2026-12-02");
  assert.equal(result.rows[1]?.amountCents, -8432);
  assert.equal(result.rows[2]?.amountCents, -120000);
  assert.equal(result.rows[2]?.category, "Housing");
});

test("money and date parsers reject invalid values", () => {
  assert.equal(parseDollarToCents("$1,234.56"), 123456);
  assert.equal(parseDollarToCents("(45.10)"), -4510);
  assert.equal(parseDollarToCents("abc"), null);
  assert.equal(parseDateToIso("2026-02-30"), null);
  assert.equal(parseDateToIso("12/31/2026"), "2026-12-31");
});

test("CSV parser explains missing columns and bad rows", () => {
  assert.throws(() => parseTransactionsCsv("date,amount\n2026-01-01,1.00"), /description/);
  assert.throws(() => parseTransactionsCsv("date,description,amount\nnot-a-date,Coffee,-4.00"), /Row 2/);
  assert.throws(() => parseTransactionsCsv("date,description,amount\n2026-01-01,Coffee,nope"), /amount/);
});
