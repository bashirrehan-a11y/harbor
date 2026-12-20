import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard, FileText, Landmark, Plus, Receipt, TrendingUp, Upload, Wallet } from "lucide-react";
import type { AccountView, ImportTransactionsResponse } from "../types";
import { api } from "../lib/api";
import { formatCurrency, formatRelativeTime } from "../lib/format";
import {
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  Modal,
  PageHeader,
  Pill
} from "../components/Ui";

type ManualAccountType = "depository" | "credit" | "loan" | "other";
type ModalKind = "add" | "import" | null;

const SAMPLE_CSV = `date,description,amount,category
2026-12-01,Paycheck,2500.00,Payroll
2026-12-02,Trader Joe's,-84.32,Groceries
2026-12-03,Rent,-1200.00,Housing
`;

function providerLabel(provider: string): string {
  const labels: Record<string, string> = {
    demo: "Synthetic demo",
    manual: "Manual import",
    plaid: "Plaid · OAuth",
    snaptrade: "SnapTrade · read-only"
  };
  return labels[provider] ?? provider;
}

function providerTone(provider: string): "gold" | "neutral" | "positive" | "outline" {
  if (provider === "demo") return "gold";
  if (provider === "manual") return "outline";
  if (provider === "plaid" || provider === "snaptrade") return "positive";
  return "neutral";
}

function subtypeLabel(account: AccountView): string {
  const labels: Record<string, string> = {
    checking: "Checking",
    savings: "Savings",
    credit_card: "Credit card",
    brokerage: "Brokerage",
    loan: "Loan"
  };
  return labels[account.subtype ?? ""] ?? account.type;
}

function AccountIcon({ type }: { type: string }) {
  if (type === "credit") return <CreditCard size={20} />;
  if (type === "investment") return <TrendingUp size={20} />;
  if (type === "loan") return <Receipt size={20} />;
  if (type === "depository") return <Landmark size={20} />;
  return <Wallet size={20} />;
}

function balanceLabel(account: AccountView): string {
  if (account.isLiability) return "Amount owed";
  if (account.type === "investment") return "Market value";
  return "Current balance";
}

function availableLabel(account: AccountView): string {
  if (account.isLiability) return "Available credit";
  return "Available";
}

export function AccountsPage() {
  const queryClient = useQueryClient();
  const accountsQuery = useQuery<{ accounts: AccountView[] }>({
    queryKey: ["accounts"],
    queryFn: () => api<{ accounts: AccountView[] }>("/accounts")
  });

  const [modal, setModal] = useState<ModalKind>(null);
  const [addForm, setAddForm] = useState({
    name: "",
    institutionName: "",
    currentBalance: "",
    type: "depository" as ManualAccountType,
    mask: ""
  });
  const [addPending, setAddPending] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const [importAccountId, setImportAccountId] = useState("");
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<ImportTransactionsResponse | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPending, setImportPending] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const accounts = accountsQuery.data?.accounts ?? [];
  const manualAccounts = accounts.filter((account) => account.provider === "manual");

  useEffect(() => {
    if (modal === "import" && !importAccountId && manualAccounts.length > 0) {
      setImportAccountId(manualAccounts[0]?.id ?? "");
    }
  }, [modal, importAccountId, manualAccounts]);

  async function refreshAll(): Promise<void> {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["overview"] }),
      queryClient.invalidateQueries({ queryKey: ["accounts"] }),
      queryClient.invalidateQueries({ queryKey: ["connections"] }),
      queryClient.invalidateQueries({ queryKey: ["audit"] }),
      queryClient.invalidateQueries({ queryKey: ["advisor-status"] }),
      queryClient.invalidateQueries({ queryKey: ["advisor-messages"] })
    ]);
  }

  function openAdd(): void {
    setAddError(null);
    setAddForm({ name: "", institutionName: "", currentBalance: "", type: "depository", mask: "" });
    setModal("add");
  }

  function openImport(accountId?: string): void {
    setImportError(null);
    setImportResult(null);
    setCsv("");
    setFileName(null);
    setImportAccountId(accountId ?? manualAccounts[0]?.id ?? "");
    if (fileInputRef.current) fileInputRef.current.value = "";
    setModal("import");
  }

  async function submitAdd(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setAddError(null);
    if (!addForm.name.trim() || !addForm.institutionName.trim() || !addForm.currentBalance.trim()) {
      setAddError("Name, institution, and current balance are required.");
      return;
    }
    if (addForm.mask.trim() && !/^\d{1,4}$/.test(addForm.mask.trim())) {
      setAddError("Last four should be 1–4 digits, or left blank.");
      return;
    }
    setAddPending(true);
    try {
      await api("/accounts/manual", {
        method: "POST",
        json: {
          name: addForm.name.trim(),
          institutionName: addForm.institutionName.trim(),
          type: addForm.type,
          currentBalance: addForm.currentBalance.trim(),
          ...(addForm.mask.trim() ? { mask: addForm.mask.trim() } : {})
        }
      });
      setModal(null);
      await refreshAll();
    } catch (error) {
      setAddError(error instanceof Error ? error.message : "Could not add the account.");
    } finally {
      setAddPending(false);
    }
  }

  async function onFileSelected(file: File | undefined): Promise<void> {
    setImportError(null);
    setImportResult(null);
    if (!file) return;
    if (file.size > 2_000_000) {
      setImportError("That file is larger than 2 MB. Split it into smaller imports.");
      return;
    }
    try {
      const text = await file.text();
      setCsv(text);
      setFileName(file.name);
    } catch {
      setImportError("The file could not be read as text.");
    }
  }

  async function submitImport(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setImportError(null);
    setImportResult(null);
    if (!importAccountId) {
      setImportError("Choose a manual account to import into.");
      return;
    }
    if (!csv.trim()) {
      setImportError("Choose a CSV file or paste CSV rows first.");
      return;
    }
    setImportPending(true);
    try {
      const result = await api<ImportTransactionsResponse>("/imports/transactions", {
        method: "POST",
        json: { accountId: importAccountId, csv }
      });
      setImportResult(result);
      setCsv("");
      setFileName(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      await refreshAll();
    } catch (error) {
      setImportError(error instanceof Error ? error.message : "Could not import transactions.");
    } finally {
      setImportPending(false);
    }
  }

  if (accountsQuery.isLoading) {
    return (
      <>
        <PageHeader eyebrow="ACCOUNTS" title="Accounts" subtitle="Every connection is read-only. Grouped by institution." />
        <LoadingState label="Loading accounts" />
      </>
    );
  }

  if (accountsQuery.isError || !accountsQuery.data) {
    return (
      <>
        <PageHeader eyebrow="ACCOUNTS" title="Accounts" subtitle="Every connection is read-only. Grouped by institution." />
        <ErrorState
          message={accountsQuery.error instanceof Error ? accountsQuery.error.message : "Could not load accounts."}
          onRetry={() => void accountsQuery.refetch()}
        />
      </>
    );
  }

  const groups = new Map<string, { institutionName: string; provider: string; accounts: AccountView[] }>();
  for (const account of accounts) {
    const key = account.provider + "::" + account.institutionName;
    const existing = groups.get(key) ?? { institutionName: account.institutionName, provider: account.provider, accounts: [] };
    existing.accounts.push(account);
    groups.set(key, existing);
  }
  const grouped = [...groups.values()].sort((a, b) => a.institutionName.localeCompare(b.institutionName) || a.provider.localeCompare(b.provider));

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="ACCOUNTS"
        title="Accounts"
        subtitle="Every connection is read-only. Grouped by institution."
        actions={
          <>
            <button className="btn btn-secondary" type="button" onClick={() => openImport()}>
              <Upload size={16} />
              Import transactions
            </button>
            <button className="btn btn-primary" type="button" onClick={openAdd}>
              <Plus size={16} />
              Add manual account
            </button>
          </>
        }
      />

      {accounts.length === 0 ? (
        <Card>
          <EmptyState
            icon={<Wallet size={24} />}
            title="No accounts yet"
            action={
              <button className="btn btn-primary" type="button" onClick={openAdd}>
                <Plus size={16} />
                Add your first manual account
              </button>
            }
          >
            This build supports manual accounts and CSV imports, plus synthetic demo data. Live read-only connections are being added separately.
          </EmptyState>
        </Card>
      ) : (
        <div className="page-stack">
          {grouped.map((group) => {
            const synced = group.accounts
              .map((account) => account.lastSyncedAt)
              .filter((value): value is string => Boolean(value))
              .sort()
              .reverse()[0] ?? null;
            return (
              <Card key={group.provider + "::" + group.institutionName} className="institution-card">
                <div className="institution-head">
                  <div className="institution-title">
                    <span className="institution-mark" aria-hidden="true">{group.institutionName.slice(0, 1).toUpperCase()}</span>
                    <div>
                      <h2>{group.institutionName}</h2>
                      <div className="institution-meta">
                        <Pill tone={providerTone(group.provider)}>{providerLabel(group.provider)}</Pill>
                        <span>{group.accounts.length} {group.accounts.length === 1 ? "account" : "accounts"}</span>
                        <span className="meta-separator" />
                        <span>Last synced {formatRelativeTime(synced)}</span>
                      </div>
                    </div>
                  </div>
                  {group.provider === "manual" ? (
                    <button
                      className="btn btn-ghost btn-small"
                      type="button"
                      onClick={() => openImport(group.accounts.find((a) => a.provider === "manual")?.id)}
                    >
                      <Upload size={14} />
                      Import CSV
                    </button>
                  ) : null}
                </div>
                <div className="account-grid">
                  {group.accounts.map((account) => (
                    <article className="account-card" key={account.id}>
                      <div className="account-top">
                        <span className="account-icon" aria-hidden="true"><AccountIcon type={account.type} /></span>
                        <div className="account-heading">
                          <h3>{account.name}</h3>
                          <p>
                            {subtypeLabel(account)}
                            {account.mask ? " · ••••" + account.mask : ""}
                          </p>
                        </div>
                      </div>
                      <div className="account-balance">
                        <span className="account-balance-label">{balanceLabel(account)}</span>
                        <strong className={account.isLiability ? "amount-negative" : ""}>{formatCurrency(account.currentBalance)}</strong>
                        {account.availableBalance !== null ? (
                          <span className="account-available">
                            {availableLabel(account)} {formatCurrency(account.availableBalance)}
                          </span>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={modal === "add"}
        title="Add a manual account"
        subtitle="Use this for an institution you prefer to update yourself. Balances stay as you enter them; imported transactions do not recalculate the balance."
        onClose={() => { if (!addPending) setModal(null); }}
      >
        <form className="form" onSubmit={(event) => void submitAdd(event)}>
          <div className="form-row">
            <label className="field">
              <span>Institution</span>
              <input
                value={addForm.institutionName}
                onChange={(event) => setAddForm({ ...addForm, institutionName: event.target.value })}
                placeholder="e.g. Truist"
                autoComplete="off"
                maxLength={80}
                required
              />
            </label>
            <label className="field">
              <span>Account name</span>
              <input
                value={addForm.name}
                onChange={(event) => setAddForm({ ...addForm, name: event.target.value })}
                placeholder="e.g. Truist Checking"
                autoComplete="off"
                maxLength={80}
                required
              />
            </label>
          </div>
          <div className="form-row">
            <label className="field">
              <span>Account type</span>
              <select
                value={addForm.type}
                onChange={(event) => setAddForm({ ...addForm, type: event.target.value as ManualAccountType })}
              >
                <option value="depository">Cash account (checking or savings)</option>
                <option value="credit">Credit card</option>
                <option value="loan">Loan</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label className="field">
              <span>{addForm.type === "credit" || addForm.type === "loan" ? "Current amount owed" : "Current balance"}</span>
              <input
                value={addForm.currentBalance}
                onChange={(event) => setAddForm({ ...addForm, currentBalance: event.target.value })}
                inputMode="decimal"
                placeholder="0.00"
                autoComplete="off"
                required
              />
            </label>
          </div>
          <label className="field field-narrow">
            <span>Last four digits (optional)</span>
            <input
              value={addForm.mask}
              onChange={(event) => setAddForm({ ...addForm, mask: event.target.value.replace(/\D/g, "").slice(0, 4) })}
              inputMode="numeric"
              placeholder="1234"
              maxLength={4}
              autoComplete="off"
            />
          </label>
          {addError ? <p className="form-error" role="alert">{addError}</p> : null}
          <div className="form-actions">
            <button className="btn btn-secondary" type="button" onClick={() => setModal(null)} disabled={addPending}>Cancel</button>
            <button className="btn btn-primary" type="submit" disabled={addPending}>{addPending ? "Adding…" : "Add account"}</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={modal === "import"}
        title="Import transactions"
        subtitle="CSV imports only go into manual accounts. Positive amounts are money in; negative amounts are money out. Re-importing the same file is deduplicated."
        onClose={() => { if (!importPending) setModal(null); }}
      >
        {manualAccounts.length === 0 ? (
          <div className="empty-inline">
            <div className="empty-icon"><FileText size={22} /></div>
            <h3>Add a manual account first</h3>
            <p>Transactions need somewhere to land. Create a manual account, then come back to import.</p>
            <button className="btn btn-primary" type="button" onClick={() => { setModal("add"); setAddError(null); }}>
              <Plus size={16} />
              Add manual account
            </button>
          </div>
        ) : (
          <form className="form" onSubmit={(event) => void submitImport(event)}>
            <label className="field">
              <span>Manual account</span>
              <select value={importAccountId} onChange={(event) => setImportAccountId(event.target.value)}>
                {manualAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.institutionName} · {account.name}
                    {account.mask ? " · ••••" + account.mask : ""}
                  </option>
                ))}
              </select>
            </label>

            <div className="field">
              <span>CSV file</span>
              <input
                ref={fileInputRef}
                className="file-input"
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={(event) => void onFileSelected(event.target.files?.[0])}
              />
              <small className="field-hint">
                {fileName ? "Loaded " + fileName : "Columns: date, description, amount, and optional category. Dates: YYYY-MM-DD or MM/DD/YYYY."}
              </small>
            </div>

            <label className="field">
              <span>Or paste CSV</span>
              <textarea
                value={csv}
                onChange={(event) => { setCsv(event.target.value); setFileName(null); setImportResult(null); }}
                rows={8}
                spellCheck={false}
                placeholder={SAMPLE_CSV}
              />
            </label>
            <div className="sample-row">
              <button className="text-button" type="button" onClick={() => { setCsv(SAMPLE_CSV); setFileName(null); setImportResult(null); }}>
                Use sample CSV
              </button>
              <span>Max 5,000 rows or 2 MB per import.</span>
            </div>

            {importError ? <p className="form-error" role="alert">{importError}</p> : null}
            {importResult ? (
              <p className="form-success" role="status">
                Imported {importResult.imported} of {importResult.rows} rows. {importResult.skipped} duplicate{importResult.skipped === 1 ? "" : "s"} skipped.
              </p>
            ) : null}

            <div className="form-actions">
              <button className="btn btn-secondary" type="button" onClick={() => setModal(null)} disabled={importPending}>Close</button>
              <button className="btn btn-primary" type="submit" disabled={importPending}>{importPending ? "Importing…" : "Import transactions"}</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
