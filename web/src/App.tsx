import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, Route, Routes } from "react-router-dom";
import type { AuthConfigResponse, AuthUser } from "./types";
import { ApiError, getAuthConfig, getMe, logout } from "./lib/api";
import { AppLayout } from "./components/AppLayout";
import { LogoMark } from "./components/Logo";
import { Spinner } from "./components/Ui";
import { LoginPage } from "./pages/LoginPage";
import { DashboardPage } from "./pages/DashboardPage";
import { AccountsPage } from "./pages/AccountsPage";
import { AdvisorPage } from "./pages/AdvisorPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { PrivacyPage } from "./pages/PrivacyPage";

function BootScreen({ label }: { label: string }) {
  return (
    <div className="boot-screen" role="status">
      <LogoMark size={54} />
      <div className="boot-copy">
        <strong>Harbor</strong>
        <span>{label}</span>
      </div>
      <Spinner size={20} />
    </div>
  );
}

function BootError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="boot-screen">
      <LogoMark size={54} />
      <div className="boot-copy">
        <strong>Harbor couldn&apos;t start</strong>
        <span>{message}</span>
      </div>
      <button className="btn btn-secondary" type="button" onClick={onRetry}>Try again</button>
    </div>
  );
}

function AuthenticatedApp({ user }: { user: AuthUser }) {
  const queryClient = useQueryClient();

  async function handleLogout(): Promise<void> {
    try {
      await logout();
    } finally {
      queryClient.clear();
      window.location.assign("/");
    }
  }

  return (
    <Routes>
      <Route element={<AppLayout user={user} onLogout={() => void handleLogout()} />}>
        <Route index element={<DashboardPage />} />
        <Route path="accounts" element={<AccountsPage />} />
        <Route path="advisor" element={<AdvisorPage />} />
        <Route path="connections" element={<ConnectionsPage />} />
        <Route path="privacy" element={<PrivacyPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default function App() {
  const configQuery = useQuery<AuthConfigResponse>({ queryKey: ["auth-config"], queryFn: getAuthConfig });
  const meQuery = useQuery<{ user: AuthUser }>({ queryKey: ["me"], queryFn: getMe });

  if (configQuery.isLoading || meQuery.isLoading) {
    return <BootScreen label="Opening your private workspace" />;
  }

  if (configQuery.isError || !configQuery.data) {
    return (
      <BootError
        message={configQuery.error instanceof Error ? configQuery.error.message : "Server configuration could not be loaded."}
        onRetry={() => { void configQuery.refetch(); void meQuery.refetch(); }}
      />
    );
  }

  if (meQuery.isError) {
    if (meQuery.error instanceof ApiError && meQuery.error.status === 401) {
      return <LoginPage config={configQuery.data} />;
    }
    return (
      <BootError
        message={meQuery.error instanceof Error ? meQuery.error.message : "Could not check your session."}
        onRetry={() => { void meQuery.refetch(); }}
      />
    );
  }

  if (!meQuery.data) {
    return (
      <BootError
        message="No session information was returned."
        onRetry={() => { void meQuery.refetch(); }}
      />
    );
  }

  return <AuthenticatedApp user={meQuery.data.user} />;
}
