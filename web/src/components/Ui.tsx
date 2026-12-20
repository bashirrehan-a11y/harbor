import { useEffect, useId } from "react";
import type { ReactNode } from "react";
import { RefreshCw, X } from "lucide-react";
import type { DataMode } from "../types";

export function PageHeader({
  eyebrow,
  title,
  subtitle,
  actions
}: {
  eyebrow: string;
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-header">
      <div className="page-header-copy">
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {subtitle ? <p className="page-subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="page-header-actions">{actions}</div> : null}
    </header>
  );
}

export function Card({ children, className = "", dark = false }: { children: ReactNode; className?: string; dark?: boolean }) {
  return <section className={"card " + (dark ? "card-dark " : "") + className}>{children}</section>;
}

export function Pill({
  children,
  tone = "neutral",
  title
}: {
  children: ReactNode;
  tone?: "neutral" | "positive" | "negative" | "gold" | "dark" | "outline";
  title?: string;
}) {
  return (
    <span className={"pill pill-" + tone} title={title}>
      {children}
    </span>
  );
}

const DATA_MODE_LABELS: Record<DataMode, { label: string; tone: "gold" | "positive" | "neutral"; hint: string }> = {
  empty: { label: "No data", tone: "neutral", hint: "No connections or manual accounts yet" },
  demo: { label: "Demo data", tone: "gold", hint: "Synthetic sample data; no real accounts are connected" },
  manual: { label: "Manual data", tone: "positive", hint: "Manual accounts and imported transactions" },
  live: { label: "Live data", tone: "positive", hint: "Read-only live connections" },
  mixed: { label: "Mixed data", tone: "neutral", hint: "A mix of demo, manual, and/or live data" }
};

export function DataModePill({ mode }: { mode: DataMode }) {
  const item = DATA_MODE_LABELS[mode] ?? DATA_MODE_LABELS.empty;
  return (
    <Pill tone={item.tone} title={item.hint}>
      <span className={"dot dot-" + item.tone} />
      {item.label}
    </Pill>
  );
}

export function Spinner({ size = 18, light = false }: { size?: number; light?: boolean }) {
  return <span className={"spinner" + (light ? " spinner-light" : "")} style={{ width: size, height: size }} aria-hidden="true" />;
}

export function LoadingState({ label = "Loading" }: { label?: string }) {
  return (
    <div className="state-box" role="status">
      <Spinner size={22} />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state-box state-box-error" role="alert">
      <div>
        <strong>Something went wrong</strong>
        <p>{message}</p>
      </div>
      {onRetry ? (
        <button className="btn btn-secondary btn-small" type="button" onClick={onRetry}>
          <RefreshCw size={14} />
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  action
}: {
  icon?: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      {icon ? <div className="empty-icon">{icon}</div> : null}
      <h3>{title}</h3>
      <div className="empty-copy">{children}</div>
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export function ProgressBar({ value, label }: { value: number; label?: string }) {
  const safe = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  return (
    <div
      className="progress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(safe * 100)}
      aria-label={label}
    >
      <span style={{ width: Math.round(safe * 100) + "%" }} />
    </div>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          <div>
            <p className="eyebrow">HARBOR</p>
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <p className="modal-subtitle">{subtitle}</p> : null}
          </div>
          <button className="icon-button" type="button" aria-label="Close" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
