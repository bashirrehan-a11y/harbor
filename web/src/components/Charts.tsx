import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import type { MonthCashFlow, NetWorthPoint } from "../types";
import { formatCurrency, formatDate, formatShortDate } from "../lib/format";

const CHART = {
  forest: "#2f6b52",
  sage: "#9bbca7",
  gold: "#c9a25e",
  terracotta: "#bd6a4a",
  grid: "rgba(21, 43, 32, 0.08)",
  ink: "#7b857d"
};

const TOOLTIP_STYLE = {
  background: "#fffdf8",
  border: "1px solid rgba(21, 43, 32, 0.12)",
  borderRadius: 12,
  boxShadow: "0 14px 34px rgba(21, 43, 32, 0.14)",
  padding: "10px 12px",
  fontSize: 12
};

export function NetWorthChart({ data }: { data: NetWorthPoint[] }) {
  const values = data.map((point) => point.netWorth);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max(1000, (max - min) * 0.15);
  const domain: [number, number] = [Math.max(0, min - pad), max + pad];

  return (
    <div className="chart-box" role="img" aria-label="Net worth trend over time">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 12, right: 6, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="netWorthFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={CHART.forest} stopOpacity={0.24} />
              <stop offset="100%" stopColor={CHART.forest} stopOpacity={0.015} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 4" />
          <XAxis
            dataKey="date"
            tickFormatter={(value) => formatShortDate(String(value))}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: CHART.ink }}
            dy={8}
            minTickGap={22}
          />
          <YAxis hide domain={domain} />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            labelFormatter={(label) => formatDate(String(label))}
            formatter={(value) => [formatCurrency(Number(value ?? 0)), "Net worth"]}
            cursor={{ stroke: "rgba(21, 43, 32, 0.16)", strokeWidth: 1 }}
          />
          <Area
            type="monotone"
            dataKey="netWorth"
            stroke={CHART.forest}
            strokeWidth={2.5}
            fill="url(#netWorthFill)"
            activeDot={{ r: 5, fill: CHART.forest, stroke: "#fffdf8", strokeWidth: 2 }}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CashFlowChart({ data }: { data: MonthCashFlow[] }) {
  return (
    <div className="chart-box chart-box-small" role="img" aria-label="Monthly income and spending">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 0, left: 0, bottom: 0 }} barGap={4}>
          <CartesianGrid vertical={false} stroke={CHART.grid} strokeDasharray="3 4" />
          <XAxis
            dataKey="label"
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11, fill: CHART.ink }}
            dy={6}
            interval={0}
          />
          <YAxis hide />
          <Tooltip
            contentStyle={TOOLTIP_STYLE}
            cursor={{ fill: "rgba(21, 43, 32, 0.05)" }}
            formatter={(value, name) => [
              formatCurrency(Number(value ?? 0), { maximumFractionDigits: 0 }),
              String(name) === "income" ? "Income" : "Spending"
            ]}
          />
          <Bar dataKey="income" fill={CHART.sage} radius={[4, 4, 0, 0]} maxBarSize={12} isAnimationActive={false} />
          <Bar dataKey="spending" fill={CHART.terracotta} radius={[4, 4, 0, 0]} maxBarSize={12} isAnimationActive={false} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
