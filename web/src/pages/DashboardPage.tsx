import { useQuery } from "@tanstack/react-query";
import { Link, useOutletContext } from "react-router-dom";
import { ArrowRight, Sparkles, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import type { AuthUser, OverviewResponse } from "../types";
import { getOverview } from "../lib/api";
import {
  Card,
  DataModePill,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Pill,
  ProgressBar
} from "../components/Ui";
import { CashFlowChart, NetWorthChart } from "../components/Charts";
import {
  firstName,
  formatCurrency,
  formatPercent,
  formatRelativeTime,
  formatShortDate,
  formatSignedCurrency
} from "../lib/format";

function greetingForNow(): string {
  const hour = new Date().getHours();
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

function categoryWidth(share: number): number {
  return Math.max(4, Math.min(100, share * 100));
}

export function DashboardPage() {
  const { user } = useOutletContext<{ user: AuthUser }>();
  const query = useQuery<OverviewResponse>({ queryKey: ["overview"], queryFn: getOverview });

  if (query.isLoading) {
    return (
      <>
        <PageHeader eyebrow="OVERVIEW" title="Your financial picture" subtitle="A calm, read-only view of what you own, owe, and are building." />
        <LoadingState label="Gathering your accounts and activity" />
      </>
    );
  }

  if (query.isError || !query.data) {
    return (
      <>
        <PageHeader eyebrow="OVERVIEW" title="Your financial picture" subtitle="A calm, read-only view of what you own, owe, and are building." />
        <ErrorState message={query.error instanceof Error ? query.error.message : "Could not load your overview."} onRetry={() => void query.refetch()} />
      </>
    );
  }

  const data = query.data;
  const name = firstName(user.displayName, user.email);
  const hasAccounts = data.accounts.length > 0;
  const trend = data.netWorth.trend;
  const firstPoint = trend[0];
  const lastPoint = trend[trend.length - 1];
  const change = firstPoint && lastPoint ? lastPoint.netWorth - firstPoint.netWorth : null;
  const changeTone = change !== null && change > 0 ? "positive" : change !== null && change < 0 ? "negative" : "neutral";
  const topCategories = data.spending.categories.slice(0, 6);
  const goals = data.goals.slice(0, 4);

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="OVERVIEW"
        title={greetingForNow() + ", " + name + "."}
        subtitle="A calm, read-only view of what you own, owe, and are building."
        actions={
          <Link className="btn btn-primary" to="/advisor">
            <Sparkles size={16} />
            Ask Harbor
          </Link>
        }
      />

      <div className="meta-row">
        <DataModePill mode={data.dataMode} />
        <span className="meta-separator" />
        <span className="meta-text">Last synced {formatRelativeTime(data.lastSyncedAt)}</span>
        <span className="meta-separator" />
        <span className="meta-text">{data.accounts.length} accounts</span>
      </div>

      {!hasAccounts ? (
        <Card>
          <EmptyState
            icon={<Wallet size={24} />}
            title="Your cockpit is ready when you are"
            action={
              <Link className="btn btn-primary" to="/accounts">
                Set up accounts
                <ArrowRight size={16} />
              </Link>
            }
          >
            Harbor has no accounts yet. Add a manual account and import a CSV, or wait for a live read-only connection to be enabled.
          </EmptyState>
        </Card>
      ) : (
        <>
          <div className="grid dashboard-grid">
            <Card className="span-8">
              <div className="card-head">
                <div>
                  <p className="card-kicker">Net worth</p>
                  <h2 className="hero-number">{formatCurrency(data.netWorth.netWorth, { maximumFractionDigits: 0 })}</h2>
                </div>
                {change !== null && firstPoint ? (
                  <Pill tone={changeTone}>
                    {change >= 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                    {formatSignedCurrency(change)}
                    <span className="pill-soft">since {formatShortDate(firstPoint.date)}</span>
                  </Pill>
                ) : null}
              </div>
              <div className="metric-strip">
                <div className="metric">
                  <span className="metric-label">Assets</span>
                  <strong>{formatCurrency(data.netWorth.assets)}</strong>
                </div>
                <div className="metric">
                  <span className="metric-label">Cash</span>
                  <strong>{formatCurrency(data.netWorth.cash)}</strong>
                </div>
                <div className="metric">
                  <span className="metric-label">Investments</span>
                  <strong>{formatCurrency(data.netWorth.investments)}</strong>
                </div>
                <div className="metric">
                  <span className="metric-label">Debt</span>
                  <strong>{formatCurrency(data.netWorth.debt)}</strong>
                </div>
              </div>
              <NetWorthChart data={trend} />
            </Card>

            <Card className="span-4">
              <div className="card-head">
                <div>
                  <p className="card-kicker">Cash flow</p>
                  <h2 className="section-number">{formatPercent(data.cashFlow.savingsRate)}</h2>
                  <p className="card-note">saved over the last {data.cashFlow.months.length} months</p>
                </div>
              </div>
              <div className="stat-list">
                <div className="stat-row">
                  <span className="stat-label"><span className="dot dot-positive" />Income</span>
                  <strong>{formatCurrency(data.cashFlow.income)}</strong>
                </div>
                <div className="stat-row">
                  <span className="stat-label"><span className="dot dot-negative" />Spending</span>
                  <strong>{formatCurrency(data.cashFlow.spending)}</strong>
                </div>
                <div className="stat-row stat-row-total">
                  <span className="stat-label">Net</span>
                  <strong className={data.cashFlow.net >= 0 ? "amount-positive" : "amount-negative"}>{formatCurrency(data.cashFlow.net)}</strong>
                </div>
              </div>
              <CashFlowChart data={data.cashFlow.months} />
            </Card>

            <Card className="span-7">
              <div className="card-head">
                <div>
                  <p className="card-kicker">Spending · last 30 days</p>
                  <h2 className="section-number">{formatCurrency(data.spending.total, { maximumFractionDigits: 0 })}</h2>
                  <p className="card-note">net spending, {formatShortDate(data.spending.periodStart)} – {formatShortDate(data.spending.periodEnd)}</p>
                </div>
              </div>
              {topCategories.length === 0 ? (
                <p className="muted-copy">No spending categories in this window.</p>
              ) : (
                <div className="category-list">
                  {topCategories.map((category) => (
                    <div className="category-row" key={category.category}>
                      <div className="category-meta">
                        <span className="category-name">{category.category}</span>
                        <span className="category-amount">
                          {formatCurrency(category.amount, { maximumFractionDigits: 0 })}
                          <small>{formatPercent(category.share, 0)}</small>
                        </span>
                      </div>
                      <div className="category-track" aria-hidden="true">
                        <span style={{ width: categoryWidth(category.share) + "%" }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <p className="fine-print">Transfers, credit-card payments, and investment contributions are excluded.</p>
            </Card>

            <Card className="span-5">
              <div className="card-head">
                <div>
                  <p className="card-kicker">Goals</p>
                  <h2 className="section-title">What you&apos;re building</h2>
                </div>
                <Pill tone="gold">{goals.length > 0 ? goals.length + " active" : "None yet"}</Pill>
              </div>
              {goals.length === 0 ? (
                <p className="muted-copy">No goals yet. Goals give your advisor a finish line to plan toward.</p>
              ) : (
                <div className="goal-list">
                  {goals.map((goal) => (
                    <div className="goal-row" key={goal.id}>
                      <div className="goal-head">
                        <span className="goal-name">{goal.name}</span>
                        <span className="goal-amount">{Math.round(goal.progress * 100)}%</span>
                      </div>
                      <ProgressBar value={goal.progress} label={goal.name} />
                      <div className="goal-foot">
                        <span>{formatCurrency(goal.current, { maximumFractionDigits: 0 })} of {formatCurrency(goal.target, { maximumFractionDigits: 0 })}</span>
                        {goal.targetDate ? <span>by {formatShortDate(goal.targetDate)}</span> : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="span-8">
              <div className="card-head">
                <div>
                  <p className="card-kicker">Recent activity</p>
                  <h2 className="section-title">The last few moves</h2>
                </div>
                <span className="meta-text">{data.recentTransactions.length} shown</span>
              </div>
              {data.recentTransactions.length === 0 ? (
                <p className="muted-copy">No transactions yet. Import a CSV from the Accounts page to get started.</p>
              ) : (
                <div className="tx-list">
                  {data.recentTransactions.map((tx) => (
                    <div className="tx-row" key={tx.id}>
                      <span className="tx-date">{formatShortDate(tx.date)}</span>
                      <div className="tx-main">
                        <span className="tx-name">{tx.name}</span>
                        <span className="tx-account">{tx.accountName}</span>
                      </div>
                      <span className="tx-category">{tx.category}</span>
                      <span className={"tx-amount " + (tx.amount >= 0 ? "amount-positive" : "amount-negative")}>
                        {formatSignedCurrency(tx.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            <Card className="span-4 advisor-cta" dark>
              <div className="advisor-cta-icon"><Sparkles size={20} /></div>
              <p className="eyebrow eyebrow-light">HARBOR ADVISOR</p>
              <h2 className="cta-title">Your numbers have a story.</h2>
              <p className="cta-copy">
                Ask about your spending, your goals, or your investments. Harbor reads the facts and lays out options. It never moves a cent.
              </p>
              <div className="cta-prompts">
                <span>&ldquo;Where did my money go last month?&rdquo;</span>
                <span>&ldquo;Am I on track for my emergency fund?&rdquo;</span>
              </div>
              <Link className="btn btn-light" to="/advisor">
                Open the advisor
                <ArrowRight size={16} />
              </Link>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
