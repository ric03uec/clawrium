// The Topology view of the Sandboxes page: one card per host, with the
// sandboxes installed on it and the agents they put there.
import { printable } from "@/lib/printable";
import { useEffect, useState } from "react";
import { hostStateValue } from "@/app/hosts/host-state";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { HostCard, type HostCardAgent } from "@/design-system/host-card";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { call, logoKind, reason, type Agent } from "@/app/agents/shared";

const go = (to: string) => location.assign(to);

type FleetHost = {
  id: string;
  name?: string;
  address?: string;
  actual_state?: string;
  readiness?: string;
  last_known_observation?: unknown;
};
type FleetSandbox = { name: string; hosts: { name: string; state: string; installed_at?: string }[] };
type Fleet = { hosts: FleetHost[]; sandboxes: FleetSandbox[]; agents: Agent[] };

// A host is past setup once it has been ready or observed.
const setUp = (host: FleetHost) =>
  Boolean(host.readiness) && (host.readiness !== "unknown" || Boolean(host.last_known_observation) || host.actual_state === "ready");

function health(host: FleetHost) {
  if (!setUp(host)) return { word: hostStateValue(host), light: "gray" } as const;
  if (host.readiness === "ready") return { word: "Healthy", light: "green" } as const;
  if (host.readiness === "unreachable") return { word: "Offline", light: "red" } as const;
  return { word: "Degraded", light: "yellow" } as const;
}

// As on a sandbox's page (#1209): a sandbox that was installed is named alone,
// one whose first install is running or has failed is named with its state.
function sandboxesOn(host: FleetHost, sandboxes: FleetSandbox[]) {
  return sandboxes.flatMap((sandbox) => {
    const on = sandbox.hosts.find((candidate) => candidate.name === host.id);
    if (!on) return [];
    return [on.installed_at ? printable(sandbox.name) : `${printable(sandbox.name)} (${on.state})`];
  });
}

function agentsOn(host: FleetHost, agents: Agent[]): HostCardAgent[] {
  return agents.flatMap((agent) => {
    const on = agent.hosts.find((candidate) => candidate.name === host.id);
    if (!on) return [];
    const failed = on.state === "failed" || agent.state === "failed";
    const light = failed ? "red" : on.state === "installed" && !on.warning ? "green" : "yellow";
    const state = failed ? "failed" : on.warning ? "installed with a warning" : on.state === "configured" ? "needs sync" : on.state;
    const title = `${state}, in sandbox ${printable(agent.sandbox.name)}`;
    return [{ id: agent.identifier, name: printable(agent.name), kind: logoKind(agent.type), light, title, href: `/agents/${encodeURIComponent(agent.identifier)}/` }];
  });
}

export function Topology() {
  const [fleet, setFleet] = useState<Fleet | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([
      call<{ hosts: FleetHost[] | null }>("/api/hosts"),
      call<{ sandboxes: FleetSandbox[] }>("/api/sandboxes"),
      call<{ agents: Agent[] }>("/api/agents"),
    ])
      .then(([hosts, sandboxes, agents]) => setFleet({ hosts: hosts.hosts ?? [], sandboxes: sandboxes.sandboxes, agents: agents.agents }))
      .catch((cause) => setError(reason(cause)));
  }, []);
  if (error) return <Callout trackingId="sandboxes.topology.error" tone="danger" title={error} role="alert" />;
  if (!fleet) return <p>Loading hosts…</p>;
  if (!fleet.hosts.length)
    return (
      <Card trackingId="sandboxes.topology.empty" className="grid justify-items-start gap-3 p-6">
        <p>No hosts yet. Add a host to install sandboxes on it.</p>
        <Button trackingId="sandboxes.topology.add-host" variant="primary" onClick={() => go("/hosts/")}>
          Add host
        </Button>
      </Card>
    );
  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
      {fleet.hosts.map((host) => {
        const sandboxes = sandboxesOn(host, fleet.sandboxes);
        const agents = agentsOn(host, fleet.agents);
        const { word, light } = health(host);
        return (
          <HostCard
            key={host.id || host.name}
            trackingId="sandboxes.topology.host"
            className="min-w-0"
            name={printable(host.name || host.id || "")}
            href={`/hosts/${encodeURIComponent(host.id || host.name || "")}/overview/`}
            kind={word}
            light={light}
            details={[
              { label: "Address", value: host.address ? <CodeText>{host.address}</CodeText> : "Not recorded" },
              // Every name is read, so this value wraps where the card would cut it off.
              { label: "Sandboxes", value: <span className="whitespace-normal break-words">{sandboxes.join(", ") || "None"}</span> },
              { label: "Agents", value: agents.length },
            ]}
            agents={agents}
            maxVisibleAgents={agents.length}
            emptyMessage={sandboxes.length ? "No agents in the sandboxes on this host." : "No sandbox is installed on this host."}
          />
        );
      })}
    </div>
  );
}
