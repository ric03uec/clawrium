// The Topology tab: one card per host that has been set up, with the agents
// whose sandbox is on it.
import { printable } from "@/lib/printable";
import { useEffect, useState } from "react";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { HostCard, type HostCardAgent } from "@/design-system/host-card";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { call, reason, type Agent } from "./shared";

const go = (to: string) => location.assign(to);

type FleetHost = {
  id: string;
  name?: string;
  address?: string;
  account?: string;
  actual_state?: string;
  readiness?: string;
  last_known_observation?: unknown;
};

// A host still in setup has never been ready or observed.
const setUp = (host: FleetHost) =>
  Boolean(host.readiness) && (host.readiness !== "unknown" || Boolean(host.last_known_observation) || host.actual_state === "ready");

function health(host: FleetHost) {
  if (host.readiness === "ready") return { word: "Healthy", light: "green" } as const;
  if (host.readiness === "unreachable") return { word: "Offline", light: "red" } as const;
  return { word: "Degraded", light: "yellow" } as const;
}

function agentsOn(host: FleetHost, agents: Agent[]): HostCardAgent[] {
  return agents.flatMap((agent) => {
    const on = agent.hosts.find((candidate) => candidate.name === host.id);
    if (!on) return [];
    const failed = on.state === "failed" || agent.state === "failed";
    const light = failed ? "red" : on.state === "installed" && !on.warning ? "green" : "yellow";
    const title = on.warning ? "installed with a warning" : on.state === "configured" ? "needs sync" : on.state;
    return [{ id: agent.identifier, name: printable(agent.name), kind: agent.type, light, title, href: `/agents/${encodeURIComponent(agent.identifier)}/` }];
  });
}

export function Topology() {
  const [fleet, setFleet] = useState<{ hosts: FleetHost[]; agents: Agent[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([call<{ hosts: FleetHost[] | null }>("/api/hosts"), call<{ agents: Agent[] }>("/api/agents")])
      .then(([hosts, agents]) => setFleet({ hosts: (hosts.hosts ?? []).filter(setUp), agents: agents.agents }))
      .catch((cause) => setError(reason(cause)));
  }, []);
  if (error) return <Callout trackingId="agents.topology.error" tone="danger" title={error} role="alert" />;
  if (!fleet) return <p>Loading hosts…</p>;
  if (!fleet.hosts.length)
    return (
      <Card trackingId="agents.topology.empty" className="grid justify-items-start gap-3 p-6">
        <p>No host is set up yet. Add a host to see which agents run on it.</p>
        <Button trackingId="agents.topology.add-host" variant="primary" onClick={() => go("/hosts/")}>
          Add host
        </Button>
      </Card>
    );
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
      {fleet.hosts.map((host) => {
        const agents = agentsOn(host, fleet.agents);
        const { word, light } = health(host);
        return (
          <HostCard
            key={host.id}
            trackingId="agents.topology.host"
            className="min-w-0"
            name={host.name || host.id}
            href={`/hosts/${encodeURIComponent(host.id)}/overview/`}
            kind={word}
            light={light}
            details={[
              { label: "Address", value: host.address ? <CodeText>{host.address}</CodeText> : "Not recorded" },
              { label: "User", value: host.account ? <CodeText>{host.account}</CodeText> : "Not recorded" },
              { label: "Agents", value: agents.length },
              { label: "Status", value: (host.readiness || "unknown").replace("_", " ") },
            ]}
            agents={agents}
            maxVisibleAgents={agents.length}
          />
        );
      })}
    </div>
  );
}
