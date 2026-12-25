// What a sandbox still needs before it can do anything (#1209). The sandbox's
// page and the Sandboxes list both read it from here. It is a guide only:
// nothing is refused because of it.
import { printable } from "@/lib/printable";

type Configurable = {
  identifier: string;
  agents?: { name: string; identifier: string; providers?: { name: string; removed?: boolean }[] }[];
  // installed_at is set by a successful install or sync and kept when a later
  // operation fails; a successful uninstall removes the host from the sandbox.
  hosts: { name: string; display_name?: string; state: string; installed_at?: string }[];
};

export type ConfigurationItem = {
  name: "Agents" | "Providers" | "Hosts";
  done: boolean;
  detail: string;
  // Where to do what is missing; a done item has none.
  action?: { label: "Add" | "Install"; accessibleName: string; href: string };
};

// "a, b and c"
export const listed = (items: string[]) => [items.slice(0, -1).join(", "), items.at(-1)].filter(Boolean).join(" and ");

export function configuration(sandbox: Configurable) {
  const agents = (sandbox.agents ?? []).map((agent) => ({
    name: printable(agent.name),
    identifier: agent.identifier,
    providers: (agent.providers ?? []).filter((provider) => !provider.removed).map((provider) => printable(provider.name)),
  }));
  const hostName = (host: Configurable["hosts"][number]) => printable(host.display_name || host.name);
  const installed = sandbox.hosts.filter((host) => host.installed_at);
  const without = agents.filter((agent) => !agent.providers.length);
  const create = `/agents/new/?sandbox=${encodeURIComponent(sandbox.identifier)}`;

  const items: ConfigurationItem[] = [
    agents.length
      ? { name: "Agents", done: true, detail: agents.map((agent) => agent.name).join(", ") }
      : { name: "Agents", done: false, detail: "No agents yet", action: { label: "Add", accessibleName: "Add agent", href: create } },
    agents.length && !without.length
      ? { name: "Providers", done: true, detail: agents.map((agent) => `${agent.name}: ${agent.providers.join(", ")}`).join("; ") }
      : {
          name: "Providers",
          done: false,
          detail: without.length ? `${listed(without.map((agent) => agent.name))} ${without.length === 1 ? "has" : "have"} no provider` : "No agents yet",
          action: { label: "Add", accessibleName: "Add provider", href: without.length ? `/agents/${encodeURIComponent(without[0].identifier)}/providers/` : create },
        },
    installed.length
      ? { name: "Hosts", done: true, detail: installed.map(hostName).join(", ") }
      : {
          name: "Hosts",
          done: false,
          detail: sandbox.hosts.map((host) => `${hostName(host)} (${host.state})`).join(", ") || "Not installed on any host",
          action: { label: "Install", accessibleName: "Install on host", href: `/sandboxes/${encodeURIComponent(sandbox.identifier)}/hosts/` },
        },
  ];
  const done = items.filter((item) => item.done).length;
  const complete = done === items.length;
  return {
    items,
    done,
    label: complete ? "Complete" : `Incomplete · ${done} of ${items.length}`,
    status: complete ? "online" : "degraded",
  };
}
