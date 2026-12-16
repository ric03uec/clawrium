const API_BASE = "/api";

async function request<T>(
  path: string,
  options?: RequestInit
): Promise<T> {
  const url = `${API_BASE}${path}`;
  const res = await fetch(url, {
    headers: {
      "Content-Type": "application/json",
      ...options?.headers,
    },
    ...options,
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API error ${res.status}: ${body}`);
  }

  return res.json();
}

export interface HostValidation {
  host: string;
  healthy: boolean;
  simulated?: boolean;
  agents: { agent: string; sandbox: string; status: string; detail: string | null }[];
}

// Backend response wrappers
interface ProvidersResponse {
  providers: Provider[];
}

interface ProviderTypesResponse {
  types: ProviderTypesMap;
}

interface IntegrationsResponse {
  integrations: Integration[];
}

interface IntegrationTypesResponse {
  types: IntegrationTypesMap;
}

interface CatalogResponse {
  models: CatalogModel[];
}

interface UsageHistoryResponse {
  data: UsageHistory[];
}

interface UsageByAgentResponse {
  data: AgentUsage[];
}

interface UsageSummaryRaw {
  period_days: number;
  total_events: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_cost: number;
}

export const api = {
  // Fleet
  getFleet: () => request<FleetResponse>("/fleet"),
  getFleetHealth: (signal?: AbortSignal) =>
    request<FleetHealthResponse>("/fleet/health", { signal }),
  getAgent: (key: string) => request<AgentDetail>(`/fleet/agents/${key}`),
  getAgentHealth: (key: string) =>
    request<AgentDetailHealth>(`/fleet/agents/${key}/health`),
  getAgentWebUI: (key: string) =>
    request<WebUIResponse>(`/fleet/agents/${key}/web-ui`),
  mintAgentPairingCode: (key: string) =>
    request<PairingCodeResponse>(`/fleet/agents/${key}/pairing-code`, {
      method: "POST",
    }),
  getAgentConnectionToken: (key: string) =>
    request<ConnectionTokenResponse>(
      `/fleet/agents/${key}/connection-token`,
      { method: "POST" },
    ),
  startAgent: (key: string) => request<ActionResponse>(`/agents/${key}/start`, { method: "POST" }),
  stopAgent: (key: string) => request<ActionResponse>(`/agents/${key}/stop`, { method: "POST" }),
  restartAgent: (key: string) => request<ActionResponse>(`/agents/${key}/restart`, { method: "POST" }),

  // Topology
  getTopology: () => request<TopologyResponse>("/fleet/topology"),
  removeHost: (hostId: string) =>
    request<{ host: string; removed: boolean }>(`/hosts/${encodeURIComponent(hostId)}`, { method: "DELETE" }),
  editHostAddress: (hostId: string, hostname: string) =>
    request<{ hostname: string }>(`/hosts/${encodeURIComponent(hostId)}/address`, {
      method: "PATCH",
      body: JSON.stringify({ hostname }),
    }),
  validateHost: (hostId: string) =>
    request<HostValidation>(`/hosts/${encodeURIComponent(hostId)}/validate`, { method: "POST" }),
  simulateHostValidation: (hostId: string) =>
    request<HostValidation>(`/hosts/${encodeURIComponent(hostId)}/validate/simulate`, { method: "POST" }),

  // Providers (unwrap from { providers: [...] })
  getProviders: async (): Promise<Provider[]> => {
    const res = await request<ProvidersResponse>("/providers");
    return res.providers;
  },
  getProviderTypes: async (): Promise<ProviderTypesMap> => {
    const res = await request<ProviderTypesResponse>("/providers/types");
    return res.types;
  },
  getModelCatalog: async (provider?: string, search?: string, limit?: number): Promise<CatalogModel[]> => {
    const params = new URLSearchParams();
    if (provider) params.set("provider", provider);
    if (search) params.set("search", search);
    if (limit) params.set("limit", String(limit));
    const qs = params.toString();
    const res = await request<CatalogResponse>(`/providers/catalog${qs ? `?${qs}` : ""}`);
    return res.models;
  },
  createProvider: (data: ProviderCreate) =>
    request<{ success: boolean; name: string }>("/providers", { method: "POST", body: JSON.stringify(data) }),
  updateProvider: (name: string, data: ProviderUpdate) =>
    request<{ success: boolean; name: string }>(`/providers/${name}`, { method: "PUT", body: JSON.stringify(data) }),
  deleteProvider: (name: string) =>
    request<{ success: boolean; name: string }>(`/providers/${name}`, { method: "DELETE" }),

  // Integrations
  getIntegrations: async (): Promise<Integration[]> => {
    const res = await request<IntegrationsResponse>("/integrations");
    return res.integrations;
  },
  getIntegrationTypes: async (): Promise<IntegrationTypesMap> => {
    const res = await request<IntegrationTypesResponse>("/integrations/types");
    return res.types;
  },
  getIntegration: (name: string) =>
    request<IntegrationDetail>(`/integrations/${name}`),
  createIntegration: (data: IntegrationCreate) =>
    request<{ success: boolean; name: string }>("/integrations", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  updateIntegrationCredentials: (
    name: string,
    data: IntegrationCredentialsUpdate,
  ) =>
    request<{ success: boolean; name: string; updated_keys: string[] }>(
      `/integrations/${name}/credentials`,
      { method: "PATCH", body: JSON.stringify(data) },
    ),
  deleteIntegration: (name: string) =>
    request<{ success: boolean; name: string }>(`/integrations/${name}`, {
      method: "DELETE",
    }),

  // Usage (unwrap from { data: [...] } and normalize field names)
  getUsageSummary: async (days = 30): Promise<UsageSummary> => {
    const raw = await request<UsageSummaryRaw>(`/usage/summary?days=${days}`);
    return {
      total_tokens: raw.total_tokens,
      total_input_tokens: raw.total_prompt_tokens,
      total_output_tokens: raw.total_completion_tokens,
      total_cost: raw.total_cost,
      total_requests: raw.total_events,
      period_days: raw.period_days,
    };
  },
  getUsageHistory: async (days = 7, granularity = "day"): Promise<UsageHistory[]> => {
    const res = await request<UsageHistoryResponse>(
      `/usage/history?days=${days}&granularity=${granularity}`
    );
    return res.data;
  },
  getUsageByAgent: async (days = 30): Promise<AgentUsage[]> => {
    const res = await request<UsageByAgentResponse>(`/usage/by-agent?days=${days}`);
    return res.data;
  },

  // Settings
  getSettings: () => request<Settings>("/settings"),
  getVersion: () => request<VersionInfo>("/settings/version"),

  // Usage management
  clearUsage: () => request<{ success: boolean; deleted: number }>("/usage", { method: "DELETE" }),
  exportUsageCsv: async (): Promise<void> => {
    const res = await fetch(`${API_BASE}/usage/export`);
    if (!res.ok) throw new Error(`Export failed: ${res.status}`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "clawrium-usage.csv";
    a.click();
    URL.revokeObjectURL(url);
  },

  // #1071 phase 6 removed the agent chat / memory / exec API helpers.
  // Operators SSH to the host for interactive sessions.

  // Agent Logs
  getAgentLogs: (key: string, lines = 100) =>
    request<LogsResponse>(`/agents/${key}/logs?lines=${lines}`),
};

// Type imports (re-exported from types.ts for convenience)
import type {
  FleetResponse,
  FleetHealthResponse,
  AgentDetail,
  AgentDetailHealth,
  ActionResponse,
  WebUIResponse,
  PairingCodeResponse,
  ConnectionTokenResponse,
  TopologyResponse,
  Provider,
  ProviderTypesMap,
  ProviderCreate,
  ProviderUpdate,
  CatalogModel,
  UsageSummary,
  UsageHistory,
  AgentUsage,
  Settings,
  VersionInfo,
  LogsResponse,
  Integration,
  IntegrationDetail,
  IntegrationTypesMap,
  IntegrationCreate,
  IntegrationCredentialsUpdate,
} from "./types";
