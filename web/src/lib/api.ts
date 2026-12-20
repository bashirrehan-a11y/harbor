import type {
  AdvisorConversationResponse,
  AdvisorStatusResponse,
  AuthConfigResponse,
  AuthUser,
  ConnectionSyncResponse,
  ConnectionsResponse,
  OverviewResponse,
  PlaidCompleteResponse,
  PlaidStartResponse,
  PostAdvisorMessageResponse,
  SnapTradeStartResponse,
  SnapTradeSyncResponse
} from "../types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  signal?: AbortSignal;
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const method = options.method ?? (options.json !== undefined ? "POST" : "GET");
  const headers: Record<string, string> = {
    "x-requested-with": "harbor"
  };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  }

  const response = await fetch("/api" + path, {
    method,
    credentials: "same-origin",
    headers,
    body,
    signal: options.signal
  });

  if (response.status === 204) return undefined as T;

  const contentType = response.headers.get("content-type") ?? "";
  let payload: unknown = null;
  if (contentType.includes("application/json")) {
    payload = await response.json().catch(() => null);
  } else {
    payload = await response.text().catch(() => "");
  }

  if (!response.ok) {
    const record = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const message =
      typeof record.message === "string"
        ? record.message
        : typeof record.error === "string"
          ? record.error.replace(/_/g, " ")
          : "Request failed with HTTP " + response.status;
    throw new ApiError(response.status, message, typeof record.error === "string" ? record.error : null);
  }

  return payload as T;
}

export function getAuthConfig(): Promise<AuthConfigResponse> {
  return api<AuthConfigResponse>("/auth/config");
}

export function getMe(): Promise<{ user: AuthUser }> {
  return api<{ user: AuthUser }>("/auth/me");
}

export function devLogin(): Promise<{ user: AuthUser }> {
  return api<{ user: AuthUser }>("/auth/dev-login", { method: "POST", json: {} });
}

export function logout(): Promise<void> {
  return api<void>("/auth/logout", { method: "POST" });
}

export function getOverview(): Promise<OverviewResponse> {
  return api<OverviewResponse>("/overview");
}

export function getAdvisorStatus(): Promise<AdvisorStatusResponse> {
  return api<AdvisorStatusResponse>("/advisor/status");
}

export function getAdvisorConversation(): Promise<AdvisorConversationResponse> {
  return api<AdvisorConversationResponse>("/advisor/messages");
}

export function postAdvisorMessage(content: string): Promise<PostAdvisorMessageResponse> {
  return api<PostAdvisorMessageResponse>("/advisor/messages", { method: "POST", json: { content } });
}

export function grantAdvisorConsent(): Promise<AdvisorStatusResponse> {
  return api<AdvisorStatusResponse>("/advisor/consent", { method: "POST", json: {} });
}

export function revokeAdvisorConsent(): Promise<AdvisorStatusResponse> {
  return api<AdvisorStatusResponse>("/advisor/consent", { method: "DELETE" });
}

export function clearAdvisorConversation(): Promise<void> {
  return api<void>("/advisor/clear", { method: "POST" });
}

export function getConnections(): Promise<ConnectionsResponse> {
  return api<ConnectionsResponse>("/connections");
}

export function startPlaidLink(targetKey: string): Promise<PlaidStartResponse> {
  return api<PlaidStartResponse>("/connections/plaid/start", { method: "POST", json: { targetKey } });
}

export function completePlaidLink(session: string): Promise<PlaidCompleteResponse> {
  return api<PlaidCompleteResponse>("/connections/plaid/complete?session=" + encodeURIComponent(session));
}

export function syncConnection(connectionId: string): Promise<ConnectionSyncResponse> {
  return api<ConnectionSyncResponse>("/connections/" + encodeURIComponent(connectionId) + "/sync", { method: "POST", json: {} });
}

export function disconnectConnection(connectionId: string): Promise<{ status: string; providerRevoked: boolean }> {
  return api<{ status: string; providerRevoked: boolean }>("/connections/" + encodeURIComponent(connectionId), { method: "DELETE" });
}

export function startSnapTradePortal(): Promise<SnapTradeStartResponse> {
  return api<SnapTradeStartResponse>("/connections/snaptrade/start", { method: "POST", json: {} });
}

export function syncSnapTrade(): Promise<SnapTradeSyncResponse> {
  return api<SnapTradeSyncResponse>("/connections/snaptrade/sync", { method: "POST", json: {} });
}

export function removeSnapTradeLocalData(): Promise<{ status: string; removed: boolean }> {
  return api<{ status: string; removed: boolean }>("/connections/snaptrade", { method: "DELETE" });
}
