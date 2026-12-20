import type { LlmCompletion, LlmMessage, LlmProvider, LlmToolCall } from "./llm.ts";
import type { ToolDefinition } from "./tools.ts";
import type {
  AccountView,
  CashFlowSummary,
  GoalView,
  HoldingView,
  InvestmentSummary,
  OverviewResponse,
  ProfileView,
  SpendingSummary,
  TransactionView
} from "../shared/types.ts";

const MONEY = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
function money(value: number): string {
  return MONEY.format(value);
}

function percent(value: number | null): string {
  if (value === null) return "n/a";
  return (value * 100).toFixed(1) + "%";
}

function actionRequest(text: string): boolean {
  return /\b(can you|could you|would you|please)\s+(transfer|move|send|pay|buy|sell|trade|place|open|close|change)\b/i.test(text)
    || /^\s*(transfer|send|move|pay|buy|sell|trade|place)\b/i.test(text);
}

function chooseTool(text: string): { name: string; args: Record<string, unknown> } {
  const lower = text.toLowerCase();
  if (/(invest|portfolio|holding|allocation|retirement|401k|brokerage)/.test(lower)) {
    return { name: "get_investments", args: {} };
  }
  if (/(goal|emergency fund|down payment|trip|save for)/.test(lower)) {
    return { name: "get_goals", args: {} };
  }
  if (/(spend|spending|category|groceries|dining|budget|where did my money go|where.*money go)/.test(lower)) {
    return { name: "get_spending_by_category", args: { days: 30 } };
  }
  if (/(cash flow|income|savings rate|save each month|monthly net|net cash)/.test(lower)) {
    return { name: "get_cash_flow", args: { months: 6 } };
  }
  if (/(account|balance|bank|checking|savings|credit card)/.test(lower)) {
    return { name: "get_accounts", args: {} };
  }
  if (/(transaction|purchase|charge|costco|merchant|recent)/.test(lower)) {
    return { name: "get_transactions", args: { limit: 10 } };
  }
  return { name: "get_overview", args: {} };
}

function toolNameForMessage(messages: LlmMessage[], toolMessage: LlmMessage): string | null {
  if (!toolMessage.tool_call_id) return null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === "assistant" && message.tool_calls) {
      const match = message.tool_calls.find((call) => call.id === toolMessage.tool_call_id);
      if (match) return match.function.name;
    }
  }
  return null;
}

function header(): string {
  return "**Local demo summary** — no AI model was called.\n\n";
}

function overviewAnswer(data: OverviewResponse): string {
  const trend = data.netWorth.trend;
  const first = trend[0];
  const last = trend[trend.length - 1];
  const change = first && last ? last.netWorth - first.netWorth : null;
  const topCategory = data.spending.categories[0];
  const lines = [
    header() + "Your net worth is **" + money(data.netWorth.netWorth) + "**" +
      (change !== null && first && last ? " — " + (change >= 0 ? "up " : "down ") + money(Math.abs(change)) + " since " + first.date : "") + ".",
    "",
    "- Assets: " + money(data.netWorth.assets) + " (cash " + money(data.netWorth.cash) + ", investments " + money(data.netWorth.investments) + ")",
    "- Debt: " + money(data.netWorth.liabilities),
    "- Last 6 months: income " + money(data.cashFlow.income) + ", spending " + money(data.cashFlow.spending) + ", savings rate " + percent(data.cashFlow.savingsRate),
    topCategory ? "- Largest 30-day category: " + topCategory.category + " (" + money(topCategory.amount) + ")" : "- No spending categories in the last 30 days.",
    data.goals.length > 0 ? "- Goals: " + data.goals.slice(0, 3).map((g) => g.name + " " + Math.round(g.progress * 100) + "%").join(", ") : "- No goals are set yet.",
    "",
    "Next step: ask about a category, a goal, or your investments for a closer look."
  ];
  return lines.join("\n");
}

function accountsAnswer(accounts: AccountView[]): string {
  if (accounts.length === 0) return header() + "No accounts are connected yet.";
  const lines = [header() + "You have **" + accounts.length + " accounts**:"];
  for (const account of accounts) {
    const balance = account.isLiability ? money(account.currentBalance) + " owed" : money(account.currentBalance);
    lines.push("- " + account.institutionName + " · " + account.name + " ·" + (account.mask ? " ••••" + account.mask + " ·" : "") + " " + balance);
  }
  lines.push("", "All connections are read-only; Harbor cannot move money or change an account.");
  return lines.join("\n");
}

function spendingAnswer(data: SpendingSummary): string {
  if (data.categories.length === 0) return header() + "I don't see any spending in that period.";
  const top = data.categories.slice(0, 6);
  return [
    header() + "Net spending for " + data.periodStart + " to " + data.periodEnd + " is **" + money(data.total) + "**.",
    "",
    ...top.map((c) => "- " + c.category + ": " + money(c.amount) + " (" + percent(c.share) + ")"),
    "",
    "Transfers, credit-card payments, and investment contributions are excluded from spending."
  ].join("\n");
}

function cashFlowAnswer(data: CashFlowSummary): string {
  const lines = [
    header() + "Over the last " + data.months.length + " months: income **" + money(data.income) + "**, spending **" + money(data.spending) + "**, savings rate **" + percent(data.savingsRate) + "**.",
    "",
    ...data.months.map((m) => "- " + m.label + ": income " + money(m.income) + ", spending " + money(m.spending) + ", net " + money(m.net))
  ];
  return lines.join("\n");
}

function investmentsAnswer(data: InvestmentSummary): string {
  if (data.holdings.length === 0) return header() + "No investment holdings are available yet.";
  const top = data.holdings.slice(0, 6);
  return [
    header() + "Investment accounts total **" + money(data.totalValue) + "** across " + data.holdings.length + " holdings.",
    "",
    "Allocation: " + data.allocation.map((a) => a.label + " " + percent(a.share)).join(" · "),
    "",
    ...top.map((h: HoldingView) => "- " + h.ticker + " — " + h.securityName + ": " + money(h.marketValue)),
    "",
    "Prices and values may be delayed; this is informational, not a recommendation to trade."
  ].join("\n");
}

function goalsAnswer(goals: GoalView[]): string {
  if (goals.length === 0) return header() + "No goals are set yet.";
  return [
    header() + "Here is your goal progress:",
    "",
    ...goals.map((g) => "- " + g.name + ": " + money(g.current) + " of " + money(g.target) + " (" + Math.round(g.progress * 100) + "%)" + (g.targetDate ? ", target " + g.targetDate : "")),
    "",
    "To project a goal, tell me the goal and how much you could add each month."
  ].join("\n");
}

function transactionsAnswer(data: { count: number; transactions: TransactionView[] }): string {
  if (data.transactions.length === 0) return header() + "I couldn't find matching transactions.";
  return [
    header() + "I found " + data.count + " matching transactions:",
    "",
    ...data.transactions.slice(0, 10).map((t) => "- " + t.date + " · " + t.name + " · " + money(t.amount) + " · " + t.category)
  ].join("\n");
}

function profileAnswer(profile: ProfileView): string {
  return [
    header() + "Saved planning profile:",
    "",
    "- Risk tolerance: " + (profile.riskTolerance ?? "not set"),
    "- Investment horizon: " + (profile.investmentHorizon ?? "not set"),
    "- Dependents: " + (profile.dependents ?? "not set"),
    "- Tax filing status: " + (profile.taxFilingStatus ?? "not set"),
    profile.notes ? "- Notes: " + profile.notes : "- Notes: none"
  ].join("\n");
}

function projectionAnswer(data: Record<string, unknown>): string {
  return [
    header() + "At " + money(Number(data.monthlyContribution ?? 0)) + " per month, the goal **" + String(data.name ?? "Goal") + "** could be reached in " + String(data.months ?? "?") + " months (around " + String(data.estimatedCompletionMonth ?? "unknown") + ").",
    "",
    "Assumptions: " + String(data.assumptions ?? "constant contributions, no investment growth.")
  ].join("\n");
}

function finalAnswer(toolName: string, content: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return header() + "The data tool returned something I couldn't read.";
  }
  const isError = parsed && typeof parsed === "object" && "error" in parsed;
  if (isError) {
    return header() + "I couldn't complete that lookup: " + String((parsed as Record<string, unknown>).error ?? "unknown error");
  }
  switch (toolName) {
    case "get_overview":
      return overviewAnswer(parsed as OverviewResponse);
    case "get_accounts":
      return accountsAnswer((parsed as { accounts: AccountView[] }).accounts);
    case "get_spending_by_category":
      return spendingAnswer(parsed as SpendingSummary);
    case "get_cash_flow":
      return cashFlowAnswer(parsed as CashFlowSummary);
    case "get_investments":
      return investmentsAnswer(parsed as InvestmentSummary);
    case "get_goals":
      return goalsAnswer((parsed as { goals: GoalView[] }).goals);
    case "get_transactions":
      return transactionsAnswer(parsed as { count: number; transactions: TransactionView[] });
    case "get_profile":
      return profileAnswer(parsed as ProfileView);
    case "project_goal":
      return projectionAnswer(parsed as Record<string, unknown>);
    default:
      return header() + "I don't have a data summary for that request.";
  }
}

export class OfflineDemoProvider implements LlmProvider {
  readonly provider = "offline";
  readonly model: string;
  readonly mode: "offline" = "offline";

  constructor(model: string) {
    this.model = model;
  }

  async complete(messages: LlmMessage[]): Promise<LlmCompletion> {
    const userMessages = messages.filter((m) => m.role === "user");
    const lastUser = userMessages[userMessages.length - 1]?.content ?? "";
    const directAction = actionRequest(lastUser);
    if (directAction) {
      return {
        content:
          header() +
          "I can't move money, trade, pay bills, or change an account. Harbor is read-only by design. I can help you understand your finances and plan what you might do yourself.",
        toolCalls: [],
        usage: null
      };
    }

    const toolMessages = messages.filter((m) => m.role === "tool");
    if (toolMessages.length === 0) {
      const choice = chooseTool(lastUser);
      const toolCall: LlmToolCall = {
        id: "call_offline_1",
        type: "function",
        function: { name: choice.name, arguments: JSON.stringify(choice.args) }
      };
      return { content: null, toolCalls: [toolCall], usage: null };
    }

    const lastTool = toolMessages[toolMessages.length - 1] as LlmMessage;
    const toolName = toolNameForMessage(messages, lastTool) ?? "get_overview";
    const content = lastTool.content ?? "{}";
    return { content: finalAnswer(toolName, content), toolCalls: [], usage: null };
  }
}
