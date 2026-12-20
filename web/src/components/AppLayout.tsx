import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import {
  ArrowRight,
  LayoutDashboard,
  Link as LinkIcon,
  LogOut,
  Menu,
  ShieldCheck,
  Sparkles,
  Wallet
} from "lucide-react";
import type { AuthUser } from "../types";
import { LogoMark } from "./Logo";
import { initials } from "../lib/format";

const NAV_ITEMS = [
  { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
  { to: "/accounts", label: "Accounts", icon: Wallet, end: false },
  { to: "/advisor", label: "Advisor", icon: Sparkles, end: false },
  { to: "/connections", label: "Connections", icon: LinkIcon, end: false },
  { to: "/privacy", label: "Privacy & audit", icon: ShieldCheck, end: false }
];

export function AppLayout({ user, onLogout }: { user: AuthUser; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const displayName = user.displayName ?? user.email;

  return (
    <div className="app-shell">
      <aside id="sidebar" className={"sidebar" + (open ? " is-open" : "")}>
        <Link to="/" className="brand" onClick={() => setOpen(false)}>
          <LogoMark size={38} />
          <span className="brand-copy">
            <strong>Harbor</strong>
            <small>Private finance</small>
          </span>
        </Link>

        <nav className="nav" aria-label="Primary navigation">
          <p className="nav-label">Workspace</p>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) => "nav-item" + (isActive ? " is-active" : "")}
              >
                <Icon size={18} strokeWidth={1.8} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="sidebar-spacer" />

        <div className="sidebar-note">
          <ShieldCheck size={18} />
          <div>
            <strong>Read-only by design</strong>
            <p>Harbor can look, plan, and explain. It cannot move money, trade, or change an account.</p>
          </div>
        </div>

        <div className="sidebar-footer">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">{initials(user.displayName, user.email)}</span>
            <span className="user-copy">
              <strong>{displayName}</strong>
              <small>{user.email}</small>
            </span>
          </div>
          <button className="logout-button" type="button" onClick={onLogout} aria-label="Sign out" title="Sign out">
            <LogOut size={17} />
          </button>
        </div>
      </aside>

      {open ? <button className="sidebar-scrim" type="button" aria-label="Close navigation" onClick={() => setOpen(false)} /> : null}

      <div className="main-content">
        <header className="topbar">
          <button className="menu-button" type="button" onClick={() => setOpen(true)} aria-label="Open navigation">
            <Menu size={20} />
          </button>
          <div className="topbar-spacer" />
          <div className="topbar-actions">
            <Link to="/advisor" className="topbar-link">
              <Sparkles size={15} />
              Ask Harbor
              <ArrowRight size={14} />
            </Link>
            <span className="readonly-pill">
              <ShieldCheck size={15} />
              Read-only
            </span>
          </div>
        </header>
        <main className="page">
          <Outlet context={{ user }} />
        </main>
      </div>
    </div>
  );
}
