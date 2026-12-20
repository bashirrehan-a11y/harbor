// Shared API/domain types. Browser code imports these type-only.

export type AccountType = "depository" | "credit" | "investment" | "loan" | "other";
export type DataMode = "empty" | "demo" | "manual" | "live" | "mixed";

export interface AccountView {
  id: string;
  name: string;
  institutionName: string;
  provider: string;
  type: AccountType;
  subtype: string | null;
  mask: string | null;
  currency: string;
  currentBalance: number;
  availableBalance: number | null;
  isLiability: boolean;
  lastSyncedAt: string | null;
}

export interface TransactionView {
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
}

export interface MonthCashFlow {
  month: string;
  label: string;
  income: number;
  spending: number;
  net: number;
}

export interface CashFlowSummary {
  months: MonthCashFlow[];
  periodStart: string;
  periodEnd: string;
  income: number;
  spending: number;
  net: number;
  savingsRate: number | null;
}

export interface CategorySpending {
  category: string;
  amount: number;
  share: number;
}

export interface SpendingSummary {
  periodStart: string;
  periodEnd: string;
  total: number;
  categories: CategorySpending[];
}

export interface NetWorthPoint {
  date: string;
  assets: number;
  liabilities: number;
  netWorth: number;
}

export interface NetWorthSummary {
  netWorth: number;
  assets: number;
  liabilities: number;
  cash: number;
  investments: number;
  debt: number;
  trend: NetWorthPoint[];
}

export interface GoalView {
  id: string;
  name: string;
  target: number;
  current: number;
  targetDate: string | null;
  category: string;
  status: string;
  progress: number;
}

export interface HoldingView {
  accountId: string;
  accountName: string;
  institutionName: string;
  ticker: string;
  securityName: string;
  assetType: string;
  quantity: number;
  price: number | null;
  marketValue: number;
  costBasis: number | null;
  asOfDate: string | null;
}

export interface AllocationSlice {
  label: string;
  value: number;
  share: number;
}

export interface InvestmentSummary {
  totalValue: number;
  holdings: HoldingView[];
  allocation: AllocationSlice[];
}

export interface ProfileView {
  riskTolerance: string | null;
  investmentHorizon: string | null;
  dependents: number | null;
  taxFilingStatus: string | null;
  notes: string | null;
}

export interface OverviewResponse {
  asOf: string;
  dataMode: DataMode;
  lastSyncedAt: string | null;
  netWorth: NetWorthSummary;
  cashFlow: CashFlowSummary;
  spending: SpendingSummary;
  recentTransactions: TransactionView[];
  goals: GoalView[];
  accounts: AccountView[];
  investments: InvestmentSummary;
  profile: ProfileView;
}

export interface ConnectionView {
  id: string;
  institutionName: string;
  institutionId: string | null;
  targetKey: string | null;
  provider: string;
  authMethod: string;
  readOnly: boolean;
  status: string;
  products: string[];
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdAt: string;
  accountCount: number;
}

export interface PlaidTargetView {
  key: string;
  label: string;
  productDescription: string;
  connected: boolean;
  connectionId: string | null;
  connectionStatus: string | null;
  institutionName: string | null;
  lastSyncedAt: string | null;
}

export interface ConnectionsResponse {
  connections: ConnectionView[];
  providerReadiness: {
    plaidConfigured: boolean;
    snapTradeConfigured: boolean;
    plaidPolicy: string;
    snapTradePolicy: string;
  };
  plaidTargets: PlaidTargetView[];
}

export interface PlaidStartInput {
  targetKey: string;
}

export interface PlaidStartResponse {
  sessionId: string;
  hostedLinkUrl: string;
  institutionId: string;
  institutionName: string;
  targetKey: string;
  products: string[];
  expiresAt: string;
}

export interface PlaidCompleteResponse {
  status: "pending" | "completed";
  connectionId?: string;
  institutionName?: string;
  syncOk?: boolean;
  syncError?: string | null;
}

export interface ConnectionSyncResponse {
  accounts: number;
  transactions: number;
  holdings: number;
  skippedNonUsdAccounts: number;
}

export interface SnapTradeStartResponse {
  redirectUri: string;
}

export interface SnapTradeSyncResponse {
  accounts: number;
  holdings: number;
  skippedNonUsdAccounts: number;
  skippedPositions: number;
}

export interface AuditEventView {
  id: number;
  action: string;
  targetType: string | null;
  targetId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AuditResponse {
  events: AuditEventView[];
}

export interface ToolCallSummary {
  name: string;
  argumentsSummary: string;
  ok: boolean;
  durationMs: number;
}

export interface AdvisorRunView {
  id: string;
  provider: string;
  model: string;
  mode: "live" | "offline";
  status: "ok" | "error";
  toolCalls: ToolCallSummary[];
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  durationMs: number | null;
  createdAt: string;
}

export interface AdvisorMessageView {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  run: AdvisorRunView | null;
}

export interface AdvisorConversationResponse {
  conversationId: string | null;
  messages: AdvisorMessageView[];
}

export interface AdvisorStatusResponse {
  provider: "offline" | "deepseek" | "openai-compatible";
  providerLabel: string;
  model: string;
  mode: "offline" | "live";
  isLive: boolean;
  consentRequired: boolean;
  consentGranted: boolean;
  consentAt: string | null;
  suggestedPrompts: string[];
}

export interface PostAdvisorMessageInput {
  content: string;
}

export interface PostAdvisorMessageResponse {
  message: AdvisorMessageView;
}

export interface CreateManualAccountInput {
  name: string;
  institutionName: string;
  type: Exclude<AccountType, "investment">;
  currentBalance: string;
  mask?: string;
}

export interface ImportTransactionsInput {
  accountId: string;
  csv: string;
}

export interface ImportTransactionsResponse {
  imported: number;
  skipped: number;
  rows: number;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string | null;
}

export interface AuthConfigResponse {
  mode: "dev" | "oidc";
  providerName: string;
  appName: string;
}

export interface ApiError {
  error: string;
}
