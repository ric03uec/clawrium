"use client";

import { useSearchParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useAgent, useAgentHealth, useFleetHealth, useTopology } from "@/hooks";
import { HostCard, PageHeader, TabBar, getTabId, getTabPanelId } from "@/design-system";
import { AgentTable } from "@/components/dashboard";
import { AGENT_STATUS_PRESENTATION } from "@/components/ui/status-dot";
import { safeDisplayText } from "@/lib/display-text";
import {
  AgentHeader,
  AgentMetrics,
  TabNav,
  TabId,
  OverviewTab,
  ConfigTab,
  LogsTab,
} from "@/components/agent-detail";

function AgentsRouter() {
  const searchParams = useSearchParams();
  const key = searchParams.get("key");
  const [activeTab, setActiveTab] = useState<TabId>("overview");

  if (!key) return <AgentsListView />;
  return (
    <AgentDetailView
      agentKey={key}
      activeTab={activeTab}
      onTabChange={setActiveTab}
    />
  );
}

function AgentsListView() {
  const [view, setView] = useState<"list" | "graph">("list");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        trackingId="agents.page.header"
        eyebrow="Fleet"
        title="Agents"
        description="All agents across your fleet"
      />
      <TabBar
        trackingId="agents.page.views"
        tabs={[
          { id: "list", label: "List" },
          { id: "graph", label: "Graph" },
        ]}
        value={view}
        onValueChange={(value) => setView(value as "list" | "graph")}
      />
      <div
        role="tabpanel"
        id={getTabPanelId("agents.page.views", view)}
        aria-labelledby={getTabId("agents.page.views", view)}
      >
        {view === "list" ? <AgentTable /> : <HostTiles />}
      </div>
    </div>
  );
}

function HostTiles() {
  const { data, isLoading, error } = useTopology();
  useFleetHealth();

  if (isLoading) return <p className="text-muted">Loading hosts...</p>;
  if (error) return <p role="alert">Failed to load hosts: {error.message}</p>;
  if (!data?.hosts.length) return <p className="text-muted">No hosts registered yet.</p>;

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {data.hosts.map((host) => (
        <HostCard
          key={host.hostname}
          trackingId="agents.graph.host-card"
          name={safeDisplayText(host.alias || host.hostname)}
          kind={host.os_family || "unknown"}
          light={host.status === "ready" ? "green" : host.status === "pending" ? "yellow" : "gray"}
          href={`/hosts?open=${encodeURIComponent(host.alias || host.hostname)}`}
          linkAs={Link}
          details={[{ label: "Address", value: safeDisplayText(host.hostname) }]}
          agents={host.agents.map((agent) => ({
            id: agent.agent_key,
            name: safeDisplayText(agent.agent_name),
            kind: agent.agent_type,
            light: AGENT_STATUS_PRESENTATION[agent.status]?.tone ?? "gray",
            title: AGENT_STATUS_PRESENTATION[agent.status]?.label ?? "Unknown",
            href: `/agents?key=${encodeURIComponent(agent.agent_key)}`,
          }))}
          maxVisibleAgents={host.agents.length}
        />
      ))}
    </div>
  );
}

function AgentDetailView({
  agentKey,
  activeTab,
  onTabChange,
}: {
  agentKey: string;
  activeTab: TabId;
  onTabChange: (tab: TabId) => void;
}) {
  const { data: agent, isLoading, error } = useAgent(agentKey);
  // #758: health is fetched in parallel and never gates the shell.
  // Children read runtime fields from `health` when present and fall
  // back to the static AgentDetail (which carries status="checking"
  // until the probe lands) so they can render a sensible default.
  const health = useAgentHealth(agentKey);
  const { data: topology } = useTopology();
  const providerEndpoint = topology?.hosts
    .flatMap((host) => host.agents)
    .find((item) => item.agent_key === agentKey)?.provider_endpoint;
  const router = useRouter();

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div className="bg-white rounded-xl border border-default p-6 shadow-sm animate-pulse h-24" />
        <div className="bg-white rounded-xl border border-default p-6 shadow-sm animate-pulse h-16" />
        <div className="bg-white rounded-xl border border-default p-6 shadow-sm animate-pulse h-96" />
      </div>
    );
  }

  if (error || !agent) {
    return (
      <div className="bg-surface rounded-xl border border-default p-12 text-center text-muted">
        <p className="mb-4">Agent not found or unreachable.</p>
        <button
          onClick={() => router.push("/agents")}
          className="text-primary-foreground hover:underline text-sm"
        >
          Back to Agents
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="text-sm text-muted">
        <button onClick={() => router.push("/agents")} className="hover:text-primary-foreground">
          Agents
        </button>
        <span className="mx-2">/</span>
        <span className="text-primary-text">{agent.agent_name}</span>
      </div>

      {/* key={agent.agent_key}: prevent local state (revealed token,
          copied flags, pairing-code mutation result) from leaking
          across agents when the user switches via the search-param-only
          route change. AgentMetrics + OverviewTab are keyed too
          (#758 S4) — no local state today, but the key keeps the
          invariant consistent so a future hook inside either component
          does not silently regress. */}
      <AgentHeader key={agent.agent_key} agent={agent} health={health.data} />

      <AgentMetrics key={agent.agent_key} agent={agent} health={health.data} />

      <div className="bg-white rounded-xl border border-default shadow-sm overflow-hidden">
        <TabNav active={activeTab} onChange={onTabChange} />
        <div
          className="min-h-[500px]"
          role="tabpanel"
          id={getTabPanelId("agent-detail.page.tabs", activeTab)}
          aria-labelledby={getTabId("agent-detail.page.tabs", activeTab)}
        >
          {activeTab === "overview" && (
            <OverviewTab
              key={agent.agent_key}
              agent={agent}
              health={health.data}
              providerEndpoint={providerEndpoint}
            />
          )}
          {activeTab === "configuration" && <ConfigTab agent={agent} />}
          {activeTab === "logs" && <LogsTab agentKey={agentKey} />}
        </div>
      </div>
    </div>
  );
}

export default function AgentsPage() {
  return (
    <Suspense fallback={<div className="text-muted">Loading...</div>}>
      <AgentsRouter />
    </Suspense>
  );
}
