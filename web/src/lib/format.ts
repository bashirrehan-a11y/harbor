export function formatCurrency(value: number, options: { maximumFractionDigits?: number; compact?: boolean } = {}): string {
  const maxDigits = options.maximumFractionDigits ?? 2;
  const formatter = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: options.compact ? "compact" : "standard",
    maximumFractionDigits: maxDigits,
    minimumFractionDigits: Math.min(2, maxDigits)
  });
  return formatter.format(value);
}

export function formatSignedCurrency(value: number): string {
  const formatted = formatCurrency(Math.abs(value));
  if (value < 0) return "-" + formatted;
  if (value > 0) return "+" + formatted;
  return formatted;
}

export function formatPercent(value: number | null, fractionDigits = 1): string {
  if (value === null) return "—";
  return (value * 100).toFixed(fractionDigits) + "%";
}

function parseDateOnly(value: string): Date {
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1, 12, 0, 0, 0);
}

export function formatDate(value: string, options: Intl.DateTimeFormatOptions = {}): string {
  const date = value.length === 10 ? parseDateOnly(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", ...options }).format(date);
}

export function formatShortDate(value: string): string {
  const date = value.length === 10 ? parseDateOnly(value) : new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" }).format(date);
}

export function formatMonthLabel(month: string): string {
  return formatShortDate(month + "-01");
}

export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

export function formatRelativeTime(value: string | null): string {
  if (!value) return "Not synced yet";
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (!Number.isFinite(diff)) return value;
  if (diff < 0) return "Just now";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + "m ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h ago";
  const days = Math.floor(hours / 24);
  if (days < 14) return days + "d ago";
  return formatDate(value);
}

export function initials(name: string | null, email: string): string {
  const source = (name ?? "").trim() || email;
  const parts = source.split(/[\s@._-]+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "H";
  const second = parts[1]?.[0] ?? "";
  return (first + second).toUpperCase();
}

export function firstName(name: string | null, email: string): string {
  const source = (name ?? "").trim();
  if (source) return source.split(/\s+/)[0] ?? source;
  return email.split("@")[0] ?? "there";
}

export function accountTypeLabel(type: string): string {
  const labels: Record<string, string> = {
    depository: "Cash",
    credit: "Credit",
    investment: "Investment",
    loan: "Loan",
    other: "Other"
  };
  return labels[type] ?? type;
}
