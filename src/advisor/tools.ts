import { z } from "zod";
import type { QueryExecutor } from "../server/db.ts";
import {
  addMonthsToMonth,
  getAccounts,
  getCashFlow,
  getGoals,
  getHoldings,
  getOverview,
  getProfile,
  getSpendingByCategory,
  getTransactions,
  monthKeyOf,
  round2,
  todayIso
} from "../core/analytics.ts";

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolExecution {
  ok: boolean;
  content: string;
  summary: string;
}

const noArgs = z.object({}).strict();

const txArgs = z.object({
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.string().min(1).max(120).optional(),
  category: z.string().min(1).max(80).optional(),
  search: z.string().min(1).max(120).optional(),
  limit: z.number().int().min(1).max(50).optional()
});

const daysArgs = z.object({
  days: z.number().int().min(1).max(365).optional()
});

const monthsArgs = z.object({
  months: z.number().int().min(1).max(12).optional()
});

const projectArgs = z.object({
  goalId: z.string().min(1).max(120),
  monthlyContribution: z.number().positive().max(10_000_000)
});

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "get_overview",
    description:
      "Get the current financial overview: net worth and its trend, cash, investments, debt, 6-month cash flow, 30-day spending by category, recent transactions, accounts, goals, and profile. Start here for broad questions.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "get_accounts",
    description: "List connected accounts with balances, institution, type, and last four digits. Read-only.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "get_transactions",
    description:
      "Search posted transactions. Amounts are in USD; negative means money out. Returns at most 50 rows, newest first. Use for specific merchants, periods, or categories.",
    parameters: {
      type: "object",
      properties: {
        fromDate: { type: "string", description: "Inclusive start date, YYYY-MM-DD" },
        toDate: { type: "string", description: "Inclusive end date, YYYY-MM-DD" },
        accountId: { type: "string", description: "Optional account id from get_accounts or get_overview" },
        category: { type: "string", description: "Optional category, case-insensitive" },
        search: { type: "string", description: "Optional text match on name, merchant, or category" },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Defaults to 20" }
      },
      additionalProperties: false
    }
  },
  {
    name: "get_spending_by_category",
    description:
      "Get net spending grouped by category for a recent window. Transfers, credit-card payments, and investment contributions are excluded; refunds reduce category spending.",
    parameters: {
      type: "object",
      properties: { days: { type: "integer", minimum: 1, maximum: 365, description: "Defaults to 30" } },
      additionalProperties: false
    }
  },
  {
    name: "get_cash_flow",
    description:
      "Get monthly income, spending, and net cash flow for the last N calendar months (1-12). Includes the current partial month.",
    parameters: {
      type: "object",
      properties: { months: { type: "integer", minimum: 1, maximum: 12, description: "Defaults to 6" } },
      additionalProperties: false
    }
  },
  {
    name: "get_investments",
    description: "Get investment holdings, total value, allocation by asset type, and cost basis where available.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "get_goals",
    description: "Get the user's financial goals with target amount, current amount, target date, and progress.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "get_profile",
    description: "Get the saved planning profile: risk tolerance, investment horizon, dependents, tax filing status, and notes.",
    parameters: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "project_goal",
    description:
      "Project when a saved goal could be reached at a constant monthly contribution, with no investment growth assumed. Returns months and estimated completion month.",
    parameters: {
      type: "object",
      properties: {
        goalId: { type: "string", description: "Goal id from get_goals" },
        monthlyContribution: { type: "number", exclusiveMinimum: 0, description: "Amount saved toward the goal each month, in USD" }
      },
      required: ["goalId", "monthlyContribution"],
      additionalProperties: false
    }
  }
];

export const TOOL_NAMES = new Set(TOOL_DEFINITIONS.map((tool) => tool.name));

function money(value: number): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);
}

function jsonResult(value: unknown, summary: string): ToolExecution {
  return { ok: true, content: JSON.stringify(value), summary };
}

function errorResult(message: string, summary = "Tool error"): ToolExecution {
  return { ok: false, content: JSON.stringify({ error: message }), summary };
}

function parseArgs<T>(schema: z.ZodType<T>, args: unknown): { ok: true; value: T } | { ok: false; message: string } {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => issue.path.join(".") + ": " + issue.message).join("; ");
    return { ok: false, message: "Invalid arguments: " + issues };
  }
  return { ok: true, value: parsed.data };
}

export async function executeTool(db: QueryExecutor, name: string, args: unknown): Promise<ToolExecution> {
  if (!TOOL_NAMES.has(name)) return errorResult("Unknown or unavailable tool");

  try {
    switch (name) {
      case "get_overview": {
        const parsed = parseArgs(noArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_overview arguments");
        const overview = await getOverview(db);
        return jsonResult(
          overview,
          "Net worth " + money(overview.netWorth.netWorth) + "; 6-month income " + money(overview.cashFlow.income) + " and spending " + money(overview.cashFlow.spending)
        );
      }
      case "get_accounts": {
        const parsed = parseArgs(noArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_accounts arguments");
        const accounts = await getAccounts(db);
        return jsonResult({ accounts }, accounts.length + " accounts");
      }
      case "get_transactions": {
        const parsed = parseArgs(txArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_transactions arguments");
        const transactions = await getTransactions(db, { ...parsed.value, limit: parsed.value.limit ?? 20 });
        return jsonResult({ count: transactions.length, transactions }, transactions.length + " transactions");
      }
      case "get_spending_by_category": {
        const parsed = parseArgs(daysArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_spending_by_category arguments");
        const result = await getSpendingByCategory(db, parsed.value.days ?? 30);
        return jsonResult(result, "Spending " + money(result.total) + " across " + result.categories.length + " categories");
      }
      case "get_cash_flow": {
        const parsed = parseArgs(monthsArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_cash_flow arguments");
        const result = await getCashFlow(db, parsed.value.months ?? 6);
        return jsonResult(result, result.months.length + "-month income " + money(result.income) + ", spending " + money(result.spending));
      }
      case "get_investments": {
        const parsed = parseArgs(noArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_investments arguments");
        const result = await getHoldings(db);
        return jsonResult(result, "Investments " + money(result.totalValue) + " across " + result.holdings.length + " holdings");
      }
      case "get_goals": {
        const parsed = parseArgs(noArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_goals arguments");
        const goals = await getGoals(db);
        return jsonResult({ goals }, goals.length + " goals");
      }
      case "get_profile": {
        const parsed = parseArgs(noArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid get_profile arguments");
        const profile = await getProfile(db);
        return jsonResult(profile, "Planning profile");
      }
      case "project_goal": {
        const parsed = parseArgs(projectArgs, args);
        if (!parsed.ok) return errorResult(parsed.message, "Invalid project_goal arguments");
        const goals = await getGoals(db);
        const goal = goals.find((g) => g.id === parsed.value.goalId);
        if (!goal) return errorResult("Goal not found", "Goal not found");
        const monthlyContribution = round2(parsed.value.monthlyContribution);
        const remaining = Math.max(0, goal.target - goal.current);
        const months = remaining === 0 ? 0 : Math.ceil(remaining / monthlyContribution);
        const today = todayIso();
        const estimatedCompletionMonth = months === 0 ? monthKeyOf(today) : addMonthsToMonth(monthKeyOf(today), months);
        return jsonResult(
          {
            goalId: goal.id,
            name: goal.name,
            target: goal.target,
            current: goal.current,
            monthlyContribution,
            months,
            estimatedCompletionMonth,
            assumptions: "Constant monthly contribution; no investment growth; goal current amount stays otherwise unchanged."
          },
          "Goal " + goal.name + ": " + months + " months"
        );
      }
      default:
        return errorResult("Unknown or unavailable tool");
    }
  } catch (error) {
    return errorResult("The data query failed", "Data query failed");
  }
}
