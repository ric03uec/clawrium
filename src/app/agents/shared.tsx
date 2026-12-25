"use client";
// What the agent pages and the sandbox's Agents tab share: the agent as the
// kernel returns it, the calls to it and the confirmation that deletes it.
import { AgentLogo } from "@/design-system/agent-logo";
import { StatusChip } from "@/design-system/status-chip";
import { printable } from "@/lib/printable";
import { useState } from "react";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";

export type AgentType = { type: string; label: string; default_version: string; provider_types: string[] };
export type Host = { name: string; display_name: string; state: string; warning?: string };
export type Held = { name: string; type: string; default: boolean; removed?: boolean; model?: string; status?: string };
export type Agent = {
  name: string;
  identifier: string;
  type: string;
  version: string;
  description: string;
  state: string;
  state_reason: string;
  default_provider: string;
  sandbox: { name: string; identifier: string };
  providers: Held[];
  hosts: Host[];
  warning?: string;
  created_at?: string;
};
export type Provider = { name: string; type: string; default_model?: string };
const providerKinds: Record<string, string> = {
  "codex-chatgpt": "Codex (ChatGPT sign-in)",
  "codex-api-key": "Codex (API key)",
  "openrouter-api-key": "OpenRouter (API key)",
  "claude-api-key": "Claude (API key)",
};
export const kindName = (type: string) => providerKinds[type] ?? type;
const agentKinds: Record<string, string> = { codex: "Codex", pi: "Pi", "claude-code": "Claude Code" };
export const agentName = (type: string) => agentKinds[type] ?? type;
// What the bundle's logo component is given for a type. Claude Code is passed by
// name, so that it draws a letter until Anthropic approves the use of its logo.
export const logoKind = (type: string) => (type === "claude-code" ? agentName(type) : type);
// An agent type with its logo, wherever a type is shown.
export const AgentKind = ({ type }: { type: string }) => (
  <span className="inline-flex items-center gap-2">
    <AgentLogo kind={logoKind(type)} trackingId="agents.agent-logo.type" />
    {agentName(type)}
  </span>
);
// An agent named in a list that has no column for its type.
export const AgentLink = ({ agent }: { agent: { name: string; identifier: string; type: string } }) => (
  <span className="inline-flex items-center gap-2">
    <AgentLogo kind={logoKind(agent.type)} trackingId="agents.agent-logo.link" />
    <a className="ds-link" href={`/agents/${encodeURIComponent(agent.identifier)}/`}>{printable(agent.name)}</a>
  </span>
);
export const acceptedNames = (kind?: AgentType) => (kind?.provider_types ?? []).map(kindName).join(", ");
export type Sandbox = { name: string; identifier: string; agents: { name: string; type: string }[] };
export type Change = { add_providers?: string[]; remove_providers?: string[]; default_provider?: string };
export type SyncNeeded = { host: string; command: string };
export type Editable = "name" | "version" | "description";

export class Refused extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}
export async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Refused(body.error || "Request failed (" + response.status + ").", response.status);
  return body as T;
}
export const send = <T,>(url: string, method: string, body: unknown) =>
  call<T>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
export const reason = (cause: unknown) => (cause instanceof Error ? cause.message : "The request failed.");

// The confirmation keeps what it showed when it opened. If the kernel says that
// has changed, it shows the new scope and waits for a fresh decision.
export function DeleteAgent({
  url,
  shown,
  onClose,
  onDeleted,
}: {
  url: string;
  shown: Agent;
  onClose: () => void;
  onDeleted: (name: string, needed: SyncNeeded[]) => void;
}) {
  const [agent, setAgent] = useState(shown);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hosts = agent.hosts.map((host) => host.display_name).join(", ");
  const confirm = async () => {
    setError("");
    setBusy(true);
    try {
      const body = await send<{ needs_sync: SyncNeeded[] }>(url, "DELETE", {
        confirm_name: agent.name,
        hosts: agent.hosts.map((host) => host.name),
      });
      onDeleted(agent.name, body.needs_sync);
    } catch (cause) {
      if (cause instanceof Refused && cause.status === 409) {
        const latest = await call<{ agent: Agent }>(url).catch(() => null);
        if (latest) setAgent(latest.agent);
      }
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      onCancel={onClose}
      destructive
      pending={busy}
      error={error}
      title={`Delete ${printable(agent.name)}?`}
      description={
        (hosts
          ? `Its sandbox ${agent.sandbox.name} is installed on: ${hosts}. No host changes now. The agent and its credentials are removed from a host at its next sync or uninstall.` +
            (agent.type === "claude-code" ? " The next sync also ends open Claude Code sessions in this sandbox." : "")
          : `Its sandbox ${agent.sandbox.name} is not installed on any host.`) + " Its providers and sandbox are not affected."
      }
      confirmLabel="Delete agent"
      onConfirm={() => void confirm()}
    />
  );
}

export function AgentState({ agent }: { agent: { state: string; warning?: string } }) {
  const [tone, word] = agent.warning
    ? ["degraded", "warning"]
    : [agent.state === "configured" ? "online" : agent.state === "failed" ? "error" : "unknown", agent.state];
  return <StatusChip trackingId="agents.status.state" status={tone} label={word} />;
}
