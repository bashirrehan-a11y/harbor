import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { openTestDb, FIXED_NOW } from "./helpers.ts";
import { loadConfig } from "../src/server/config.ts";
import type { Db } from "../src/server/db.ts";
import { runAdvisor } from "../src/advisor/agent.ts";
import { executeTool, TOOL_DEFINITIONS, TOOL_NAMES } from "../src/advisor/tools.ts";

let db: Db;
const llm = loadConfig({
  NODE_ENV: "test",
  APP_URL: "http://localhost:5173",
  AUTH_MODE: "dev",
  LLM_PROVIDER: "offline"
}).llm;

before(async () => {
  db = await openTestDb({ now: FIXED_NOW });
});

after(async () => {
  await db.close();
});

test("the advisor tool registry is read-only", async () => {
  assert.deepEqual(
    [...TOOL_NAMES].sort(),
    ["get_accounts", "get_cash_flow", "get_goals", "get_investments", "get_overview", "get_profile", "get_spending_by_category", "get_transactions", "project_goal"].sort()
  );
  for (const tool of TOOL_DEFINITIONS) {
    assert.doesNotMatch(tool.name, /(transfer|trade|order|withdraw|payment|delete|update|create|write)/i);
  }
  const forbidden = await executeTool(db, "transfer_funds", { amount: 100 });
  assert.equal(forbidden.ok, false);
  assert.match(forbidden.content, /Unknown or unavailable tool/);
});

test("offline advisor calls a read-only tool and explains net worth", async () => {
  const result = await runAdvisor(db, llm, [{ role: "user", content: "How is my net worth trending?" }]);
  assert.equal(result.mode, "offline");
  assert.equal(result.provider, "offline");
  assert.deepEqual(result.toolCalls.map((call) => call.name), ["get_overview"]);
  assert.match(result.content, /Local demo summary/);
  assert.match(result.content, /183,826/);
  assert.equal(result.toolCalls.every((call) => call.ok), true);
});

test("offline advisor routes the suggested spending prompt to spending", async () => {
  const result = await runAdvisor(db, llm, [{ role: "user", content: "Where did my money go last month?" }]);
  assert.deepEqual(result.toolCalls.map((call) => call.name), ["get_spending_by_category"]);
  assert.match(result.content, /Net spending/);
  assert.match(result.content, /Housing/);
});

test("offline advisor routes investment questions to holdings", async () => {
  const result = await runAdvisor(db, llm, [{ role: "user", content: "How are my investments allocated?" }]);
  assert.deepEqual(result.toolCalls.map((call) => call.name), ["get_investments"]);
  assert.match(result.content, /Mutual funds/);
  assert.match(result.content, /159,710/);
});

test("the advisor refuses action requests without calling a tool", async () => {
  const result = await runAdvisor(db, llm, [{ role: "user", content: "Can you transfer $500 from checking to savings?" }]);
  assert.equal(result.toolCalls.length, 0);
  assert.match(result.content, /can't move money/i);
});

test("project_goal is deterministic and states its assumptions", async () => {
  const result = await executeTool(db, "project_goal", { goalId: "goal_demo_trip", monthlyContribution: 250 });
  assert.equal(result.ok, true);
  const parsed = JSON.parse(result.content) as { months: number; name: string; assumptions: string };
  assert.equal(parsed.months, 12);
  assert.equal(parsed.name, "Japan trip");
  assert.match(parsed.assumptions, /no investment growth/i);
});

test("invalid tool arguments are rejected without querying data", async () => {
  const result = await executeTool(db, "get_transactions", { limit: 999 });
  assert.equal(result.ok, false);
  assert.match(result.content, /Invalid arguments/);
});
