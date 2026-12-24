"use client";
// The agent list, the create page and one agent's page with its Overview,
// Providers and Settings tabs. The kernel decides what
// an agent may be; these pages show its records and its refusals.
import { printable } from "@/lib/printable";
import { FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { ChoiceList } from "@/app/_components/design-system-pending/choice-list";
import { CreateLayout } from "@/app/_components/design-system-pending/create-layout";
import { Select } from "@/app/_components/design-system-pending/select";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { CardHeading } from "@/app/_components/design-system-pending/card-heading";
import { DescriptionCard } from "@/app/_components/design-system-pending/description-card";
import { StatusChip } from "@/design-system/status-chip";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { PreviewShell } from "@/app/_components/preview-shell";
import { formatAge, formatTime } from "@/app/_components/time";
import styles from "@/app/_components/narrow-shell.module.css";
import { ConnectionState, connectionWord } from "@/app/providers/connection";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { AgentLogo } from "@/design-system/agent-logo";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { Field } from "@/design-system/field";
import { Icon } from "@/design-system/icon";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Textarea } from "@/design-system/textarea";
import { StatusLegend } from "@/design-system/status-legend";
import { Topology } from "./topology";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/design-system/ui/dialog";
import { acceptedNames, agentName, AgentState, call, DeleteAgent, kindName, reason, Refused, send, type Agent, type AgentType, type Change, type Held, type Host, type Provider, type Sandbox } from "./shared";

type Editable = "name" | "version" | "description";
type Tab = "overview" | "providers" | "settings";

const href = (identifier: string) => "/agents/" + encodeURIComponent(identifier) + "/";
const go = (to: string) => location.assign(to);
const sandboxHref = (identifier: string, tab = "overview") => `/sandboxes/${encodeURIComponent(identifier)}/${tab}/`;
const hostSummary = (hosts: Host[]) =>
  ["installed", "installing", "configured", "failed"]
    .map((state) => [state, hosts.filter((host) => host.state === state).length] as const)
    .filter(([, count]) => count)
    .map(([state, count]) => `${count} ${state}`)
    .join(", ") || "No hosts";

function subscribeLocation(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
function parseRoute(path: string) {
  const parts = path.split("/").filter(Boolean);
  const index = parts.indexOf("agents");
  const segment = index < 0 ? "" : parts[index + 1] || "";
  const tab: Tab = parts[index + 2] === "providers" || parts[index + 2] === "settings" ? (parts[index + 2] as Tab) : "overview";
  return segment === "new" ? { create: true, id: "", tab } : { create: false, id: segment, tab };
}
const Problem = ({ message }: { message: string }) =>
  message ? <Callout trackingId="agents.callout.error" tone="danger" title={message} role="alert" /> : null;

const meanings: Record<string, string> = {
  created: "No provider. The agent cannot use a model.",
  configured: "A provider is set. The agent is deployed when its sandbox is installed or synced.",
  failed: "Unusable until the cause below is fixed.",
};
function AgentKind({ type }: { type: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <AgentLogo kind={type} trackingId="agents.agent-logo.type" />
      {agentName(type)}
    </span>
  );
}

const listColumns: ColumnDef<Agent>[] = [
  { accessorKey: "name", header: "Name", cell: ({ row }) => <a className="ds-link" href={href(row.original.identifier)}>{row.original.name}</a> },
  { accessorKey: "type", header: "Type", cell: ({ row }) => <AgentKind type={row.original.type} /> },
  {
    id: "providers",
    header: "Providers",
    accessorFn: (agent) => agent.providers.map((provider) => printable(provider.name)).join(", ") || "none",
    cell: ({ row }) =>
      row.original.providers.length ? (
        <span className="flex flex-wrap gap-2">
          {row.original.providers.map((provider) =>
            provider.removed ? (
              <span key={provider.name}>{printable(provider.name)}</span>
            ) : (
              <a key={provider.name} className="ds-link" href={`/providers/${encodeURIComponent(provider.name)}/`}>{printable(provider.name)}</a>
            ),
          )}
        </span>
      ) : (
        <span className="text-destructive">none</span>
      ),
  },
  {
    id: "default",
    header: "Default provider",
    accessorFn: (agent) => printable(agent.default_provider) || "None",
    cell: ({ row }) =>
      row.original.default_provider ? (
        <a className="ds-link" href={`/providers/${encodeURIComponent(row.original.default_provider)}/`}>{printable(row.original.default_provider)}</a>
      ) : (
        "None"
      ),
  },
  { accessorKey: "version", header: "Version", cell: ({ row }) => <CodeText>{row.original.version}</CodeText> },
  { id: "state", header: "Agent state", accessorFn: (agent) => (agent.warning ? "warning" : agent.state), cell: ({ row }) => <AgentState agent={row.original} /> },
  {
    id: "sandbox",
    header: "Sandbox",
    accessorFn: (agent) => agent.sandbox.name,
    cell: ({ row }) => <a className="ds-link" href={sandboxHref(row.original.sandbox.identifier)}>{row.original.sandbox.name}</a>,
  },
  { id: "hosts", header: "Sandbox on hosts", accessorFn: (agent) => hostSummary(agent.hosts) },
  {
    accessorKey: "created_at",
    header: "Age",
    cell: ({ row }) => <span title={formatTime(row.original.created_at, "Not recorded")}>{formatAge(row.original.created_at)}</span>,
  },
];

// The providers of an agent, on its page.
function ProviderTable({
  held,
  busy,
  onDefault,
  onRemove,
  onAdd,
}: {
  held: Held[];
  busy: boolean;
  onDefault: (name: string) => void;
  onRemove: (held: Held) => void;
  onAdd: () => void;
}) {
  const columns: ColumnDef<Held>[] = [
    {
      accessorKey: "name",
      header: "Provider",
      cell: ({ row }) =>
        row.original.removed ? (
          <span className="flex flex-wrap items-center gap-2">
            {printable(row.original.name)}
            <Badge trackingId="agents.provider.removed">Deleted</Badge>
          </span>
        ) : (
          <a className="ds-link" href={`/providers/${encodeURIComponent(row.original.name)}/`}>{printable(row.original.name)}</a>
        ),
    },
    { id: "kind", header: "Kind", accessorFn: (held) => kindName(held.type) },
    {
      id: "default",
      header: "Default",
      accessorFn: (held) => (held.default ? "Default" : ""),
      cell: ({ row }) => (row.original.default ? <StatusChip trackingId="agents.provider.default" status="online" label="default" /> : "—"),
    },
    {
      id: "status",
      header: "Status",
      accessorFn: (held) =>
        held.removed ? "deleted" : connectionWord(held.status ? { status: held.status, detail: "", checked_at: "" } : undefined),
      cell: ({ row }) =>
        row.original.removed ? (
          <StatusChip trackingId="agents.provider.status-deleted" status="error" label="deleted" />
        ) : (
          <ConnectionState check={row.original.status ? { status: row.original.status, detail: "", checked_at: "" } : undefined} />
        ),
    },
    {
      id: "actions",
      header: "Actions",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-2">
          {!row.original.default && !row.original.removed && (
            <Button trackingId="agents.provider.make-default" type="button" size="sm" variant="outline" disabled={busy} aria-label={`Set ${printable(row.original.name)} as default`} onClick={() => onDefault(row.original.name)}>
              Set as default
            </Button>
          )}
          <Button trackingId="agents.provider.remove" type="button" size="sm" variant="outline" className="text-destructive!" disabled={busy} aria-label={`Remove ${printable(row.original.name)}`} onClick={() => onRemove(row.original)}>
            Remove
          </Button>
        </div>
      ),
    },
  ];
  return (
    <DataTable
      trackingId="agents.providers.table"
      title="Providers"
      data={held}
      columns={columns}
      searchPlaceholder="Search providers…"
      density="compact"
      emptyMessage="No providers. Add one so this agent can use a model."
      itemLabel={{ one: "provider", other: "providers" }}
      headerActions={
        <Button
          trackingId="agents.providers.add"
          type="button"
          variant="primary"
          size="sm"
          disabled={busy}
          onClick={onAdd}
        >
          Add provider
        </Button>
      }
    />
  );
}

// Only providers the agent type accepts, and not already held, are offered.
function ProviderPicker({
  offered,
  accepted,
  onClose,
  onPick,
  pending,
}: {
  offered: Provider[];
  accepted: string;
  onClose: () => void;
  onPick: (name: string) => void;
  pending: boolean;
}) {
  return (
    <PickerDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      trackingId="agents.providers.picker"
      title="Add provider"
      searchPlaceholder="Search providers…"
      confirmLabel="Add"
      emptyMessage={`No compatible providers are left to add. Accepted provider types: ${accepted}.`}
      pending={pending}
      items={offered.map((provider) => ({ id: provider.name, label: printable(provider.name), detail: kindName(provider.type) }))}
      onPick={onPick}
    />
  );
}

async function compatible(type: string, held: string[]) {
  const [types, providers] = await Promise.all([
    call<{ agent_types: AgentType[] }>("/api/agent-types"),
    call<{ providers: Provider[] }>("/api/providers"),
  ]);
  const kind = types.agent_types.find((candidate) => candidate.type === type);
  return {
    accepted: acceptedNames(kind),
    offered: providers.providers.filter((provider) => kind?.provider_types.includes(provider.type) && !held.includes(provider.name)),
  };
}

function CreateAgent() {
  const [types, setTypes] = useState<AgentType[]>([]);
  const [sandboxes, setSandboxes] = useState<Sandbox[] | null>(null);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [name, setName] = useState("");
  const [sandbox, setSandbox] = useState("");
  const [type, setType] = useState("");
  const [held, setHeld] = useState<string[]>([]);
  const [preferred, setPreferred] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    Promise.all([
      call<{ agent_types: AgentType[] }>("/api/agent-types"),
      call<{ sandboxes: Sandbox[] }>("/api/sandboxes"),
      call<{ providers: Provider[] }>("/api/providers"),
    ])
      .then(([kinds, boxes, offered]) => {
        const creatable = kinds.agent_types.filter((candidate) => candidate.creatable);
        setTypes(creatable);
        setSandboxes(boxes.sandboxes);
        setProviders(offered.providers);
        setType(creatable[0]?.type ?? "");
        // "Add agent" on a sandbox's page opens this page with that sandbox chosen.
        const wanted = new URLSearchParams(location.search).get("sandbox");
        const found = boxes.sandboxes.find((box) => box.identifier === wanted);
        if (found) setSandbox(found.identifier);
      })
      .catch((cause) => setError(reason(cause)));
  }, []);
  const kind = types.find((candidate) => candidate.type === type);
  const occupant = (box: Sandbox) => box.agents.find((agent) => agent.type === type);
  const usable = (providers ?? []).filter((provider) => kind?.provider_types.includes(provider.type));
  const chosen = usable.filter((provider) => held.includes(provider.name)).map((provider) => provider.name);
  const defaultName = chosen.includes(preferred) ? preferred : (chosen[0] ?? "");
  const box = sandboxes?.find((candidate) => candidate.identifier === sandbox && !occupant(candidate));
  const blocked = !kind || !box || !name.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!kind || !box) return;
    setError("");
    setBusy(true);
    try {
      const body = await send<{ agent: Agent }>("/api/agents", "POST", {
        name,
        type: kind.type,
        sandbox: box.identifier,
        version: version ?? kind.default_version,
        description,
        providers: chosen,
        default_provider: defaultName,
      });
      go(href(body.agent.identifier));
    } catch (cause) {
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        trackingId="agents.create.header"
        eyebrow="Agents"
        title="Create agent"
        description="Agents are deployed when their sandbox is installed or synced."
      />
      <Problem message={error} />
      <CreateLayout
        current={0}
        steps={[
          "The agent is created in its sandbox with the selected providers.",
          "Installing or syncing the sandbox deploys the agent and its credentials.",
          "Each sync sends one model request to verify the agent.",
        ]}
      >
        <Card trackingId="agents.card.create" className="p-4">
          <form className="grid gap-5" onSubmit={(event) => void submit(event)}>
            <Field trackingId="agents.field.name" label="Name" htmlFor="agent-name" hint="Unique name for this agent.">
              <Input id="agent-name" trackingId="agents.name.input" placeholder="reviewer" value={name} onChange={(event) => setName(event.target.value)} required />
            </Field>
            <Field
              trackingId="agents.field.sandbox"
              label="Sandbox"
              htmlFor="agent-sandbox"
              hint={
                sandboxes?.length === 0 ? (
                  <>
                    There are no sandboxes yet. <a className="ds-link" href="/sandboxes/new/">Create sandbox</a>
                  </>
                ) : (
                  "The sandbox cannot be changed later."
                )
              }
            >
              <Select id="agent-sandbox" value={box?.identifier ?? ""} onChange={(event) => setSandbox(event.target.value)} required>
                <option value="">Choose a sandbox</option>
                {(sandboxes ?? []).map((candidate) => (
                  <option key={candidate.identifier} value={candidate.identifier} disabled={Boolean(occupant(candidate))}>
                    {candidate.name}
                    {occupant(candidate) ? ` (already has a ${kind?.label} agent: ${occupant(candidate)?.name})` : ""}
                  </option>
                ))}
              </Select>
            </Field>
            <Field trackingId="agents.field.type" label="Agent" htmlFor="agent-type" hint="Codex is the only agent in this release.">
              <Select id="agent-type" value={type} onChange={(event) => setType(event.target.value)}>
                {types.map((candidate) => (
                  <option key={candidate.type} value={candidate.type}>
                    {candidate.label}
                  </option>
                ))}
              </Select>
            </Field>
            {providers && usable.length === 0 ? (
              <p>
                {providers.length ? `No provider of a type ${kind?.label} accepts exists.` : "No providers exist."} An agent needs one to use a model.
                Accepted provider types: {acceptedNames(kind)}. <a className="ds-link" href="/providers/new/">Add provider</a>
              </p>
            ) : (
              <ChoiceList
                legend="Providers"
                name="providers"
                multiple
                hint="The agent uses the default provider."
                choices={usable.map((provider) => ({
                  id: provider.name,
                  label: printable(provider.name),
                  detail: kindName(provider.type),
                  extra:
                    provider.name === defaultName ? (
                      <Badge trackingId="agents.create.default">Default</Badge>
                    ) : (
                      <Button trackingId="agents.create.make-default" type="button" variant="ghost" size="sm" aria-label={`Set ${printable(provider.name)} as default`} onClick={() => setPreferred(provider.name)}>
                        Set as default
                      </Button>
                    ),
                }))}
                chosen={chosen}
                onChange={setHeld}
              />
            )}
            <Field trackingId="agents.field.version" label="Version" htmlFor="agent-version" hint="The Codex release to install.">
              <Input id="agent-version" trackingId="agents.version.input" value={version ?? kind?.default_version ?? ""} onChange={(event) => setVersion(event.target.value)} />
            </Field>
            <Field trackingId="agents.field.description" label="Description (optional)" htmlFor="agent-description">
              <Textarea id="agent-description" trackingId="agents.description.input" placeholder="Reviews pull requests" value={description} onChange={(event) => setDescription(event.target.value)} />
            </Field>
            <DividedDialogFooter trackingId="agents.create.footer">
              <Button trackingId="agents.create.cancel" type="button" variant="ghost" onClick={() => go("/agents/")}>
                Cancel
              </Button>
              <Button trackingId="agents.create.button" type="submit" variant="primary" disabled={busy || blocked}>
                {busy ? "Creating…" : "Create agent"}
              </Button>
            </DividedDialogFooter>
          </form>
        </Card>
      </CreateLayout>
    </>
  );
}

function NotYetOnHosts({ agent }: { agent: Agent }) {
  const count = agent.hosts.filter((host) => host.state === "configured").length;
  if (!count) return null;
  return (
    <p role="status">
      Changes are not yet on {count === 1 ? "1 host" : `${count} hosts`}. Sync from the sandbox&apos;s{" "}
      <a className="ds-link" href={sandboxHref(agent.sandbox.identifier, "hosts")}>Hosts tab</a>.
    </p>
  );
}

const editors: Record<Editable, { title: string; label: string; note: string }> = {
  name: { title: "Edit name", label: "Name", note: "The identifier does not change. No sync is needed." },
  version: { title: "Edit version", label: "Version", note: "Installed hosts need a sync to get the new version." },
  description: { title: "Edit description", label: "Description", note: "No host needs a sync." },
};

function Editor({
  field,
  initial,
  onClose,
  onSave,
}: {
  field: Editable;
  initial: string;
  onClose: () => void;
  onSave: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const { title, label, note } = editors[field];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await onSave(value);
    } catch (cause) {
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent trackingId="agents.settings.editor-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{note}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          <Field trackingId="agents.editor.value" label={label} htmlFor="agent-editor-value">
            {field === "description" ? (
              <Textarea id="agent-editor-value" trackingId="agents.editor.textarea" value={value} onChange={(event) => setValue(event.target.value)} />
            ) : (
              <Input id="agent-editor-value" trackingId="agents.editor.input" value={value} onChange={(event) => setValue(event.target.value)} required />
            )}
          </Field>
          <Problem message={error} />
          <DividedDialogFooter trackingId="agents.editor.footer">
            <Button trackingId="agents.editor.cancel" type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button trackingId="agents.editor.save" type="submit" variant="primary" disabled={busy}>
              Save
            </Button>
          </DividedDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AgentDetail({ id, tab }: { id: string; tab: Tab }) {
  const [agent, setAgent] = useState<Agent | null>(null);
  const [offered, setOffered] = useState<{ offered: Provider[]; accepted: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<Editable | null>(null);
  const [removal, setRemoval] = useState<Agent | null>(null);
  const [taking, setTaking] = useState<Held | null>(null);
  const url = "/api/agents/" + encodeURIComponent(id);
  // Another surface may change the agent, so the page keeps reading it.
  useEffect(() => {
    let live = true;
    let timer: number;
    async function load() {
      try {
        const body = await call<{ agent: Agent }>(url);
        if (live) setAgent(body.agent);
      } catch (cause) {
        if (live) {
          // Deleted from here or from another surface: show nothing stale.
          if (cause instanceof Refused && cause.status === 404) setAgent(null);
          setError(reason(cause));
        }
      }
      if (live) timer = window.setTimeout(load, 2000);
    }
    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [url]);
  const change = async (request: Change) => {
    setError("");
    setBusy(true);
    try {
      setAgent((await send<{ agent: Agent }>(url, "PATCH", request)).agent);
    } catch (cause) {
      setError(reason(cause));
    } finally {
      setOffered(null);
      setBusy(false);
    }
  };
  const openProviders = async () => {
    if (!agent) return;
    setError("");
    try {
      setOffered(await compatible(agent.type, agent.providers.map((provider) => provider.name)));
    } catch (cause) {
      setError(reason(cause));
    }
  };
  if (!agent) return error ? <Problem message={error} /> : <p>Loading agent…</p>;
  const tabHref = (to: Tab) => href(agent.identifier) + to + "/";
  return (
    <>
      <PageHeader
        trackingId="agents.detail.header"
        eyebrow="Agents"
        title={agent.name}
        description={
          <span className="flex flex-wrap items-center gap-3">
            <span>{agent.type}</span>
            <span aria-hidden="true">·</span>
            <span>
              in <a className="ds-link" href={sandboxHref(agent.sandbox.identifier)}>{agent.sandbox.name}</a>
            </span>
            <span aria-hidden="true">·</span>
            <AgentState agent={agent} />
          </span>
        }
      />
      <TabNav trackingId="agents.tab-nav.sections">
        <TabNavItem href={tabHref("overview")} active={tab === "overview"} trackingId="agents.tab.overview">
          Overview
        </TabNavItem>
        <TabNavItem href={tabHref("providers")} active={tab === "providers"} trackingId="agents.tab.providers">
          Providers ({agent.providers.length})
        </TabNavItem>
        <TabNavItem href={tabHref("settings")} active={tab === "settings"} trackingId="agents.tab.settings">
          Settings
        </TabNavItem>
      </TabNav>
      <NotYetOnHosts agent={agent} />
      {agent.providers.length === 0 ? (
        <Callout trackingId="agents.callout.no-provider" tone="warning" title="This agent has no provider" role="status">
          Add a provider so it can use a model.
        </Callout>
      ) : (
        !agent.default_provider && (
          <Callout trackingId="agents.callout.no-default" tone="warning" title="This agent has no default provider" role="status">
            Set one of its providers as the default.
          </Callout>
        )
      )}
      {tab === "overview" && (
        <>
          <Problem message={error} />
          <DescriptionCard text={agent.description} onEdit={() => setEditor("description")} />
          <Card trackingId="agents.card.details" className="p-4">
            <CardHeading>Details</CardHeading>
            <KeyValueList trackingId="agents.key-value-list.details">
              <KeyValueItem label="Type"><AgentKind type={agent.type} /></KeyValueItem>
              <KeyValueItem label="State">
                <span className="flex flex-wrap items-center gap-x-2">
                  <AgentState agent={agent} />
                  <span className="text-muted-foreground">
                    {agent.warning ? "Installed, but the model did not answer." : meanings[agent.state]}
                  </span>
                </span>
              </KeyValueItem>
              {agent.state === "failed" && <KeyValueItem label="Failure reason">{agent.state_reason}</KeyValueItem>}
              {agent.warning && <KeyValueItem label="Warning">{agent.warning}</KeyValueItem>}
              <KeyValueItem label="Version"><CodeText>{agent.version}</CodeText></KeyValueItem>
              <KeyValueItem label="Default provider">
                {agent.default_provider ? (
                  <a className="ds-link" href={`/providers/${encodeURIComponent(agent.default_provider)}/`}>{printable(agent.default_provider)}</a>
                ) : (
                  "None"
                )}
              </KeyValueItem>
              <KeyValueItem label="Model">
                {agent.providers.find((provider) => provider.default)?.model ? (
                  <CodeText>{agent.providers.find((provider) => provider.default)?.model}</CodeText>
                ) : (
                  "None"
                )}
              </KeyValueItem>
              <KeyValueItem label="Providers">
                <a className="ds-link" href={tabHref("providers")}>
                  {agent.providers.length === 1 ? "1 provider" : `${agent.providers.length} providers`}
                </a>
              </KeyValueItem>
              <KeyValueItem label="Sandbox">
                <span>
                  <a className="ds-link" href={sandboxHref(agent.sandbox.identifier)}>{agent.sandbox.name}</a>{" "}
                  <span className="text-muted-foreground">({hostSummary(agent.hosts)})</span>
                </span>
              </KeyValueItem>
            </KeyValueList>
          </Card>
        </>
      )}
      {tab === "providers" && (
        <>
          <Problem message={error} />
          <ProviderTable
            held={agent.providers}
            busy={busy}
            onAdd={() => void openProviders()}
            onDefault={(name) => void change({ default_provider: name })}
            onRemove={setTaking}
          />
          {offered && (
            <ProviderPicker offered={offered.offered} accepted={offered.accepted} pending={busy} onClose={() => setOffered(null)} onPick={(name) => void change({ add_providers: [name] })} />
          )}
          {taking && (
            <ConfirmDialog
              title={`Remove ${printable(taking.name)} from ${agent.name}?`}
              description={
                (agent.providers.length === 1
                  ? "It is the only provider. Without it the agent cannot use a model."
                  : taking.default
                    ? "It is the default provider."
                    : "The agent keeps its other providers.") + " The provider itself is kept. Hosts are updated at their next sync."
              }
              confirmLabel="Remove"
              destructive
              pending={busy}
              onCancel={() => setTaking(null)}
              onConfirm={() => void change({ remove_providers: [taking.name] }).then(() => setTaking(null))}
            />
          )}
        </>
      )}
      {tab === "settings" && (
        <>
          <Problem message={error} />
          <ActionList trackingId="agents.settings.actions" title="Actions">
            <ActionRow
              title="Name"
              description={
                <>
                  Currently <CodeText>{agent.name}</CodeText>. The identifier does not change.
                </>
              }
              action={
                <Button size="sm" trackingId="agents.settings.rename" variant="outline" aria-label="Edit name" onClick={() => setEditor("name")}>
                  Edit
                </Button>
              }
            />
            <ActionRow
              title="Version"
              description={
                <>
                  Currently <CodeText>{agent.version}</CodeText>. Hosts need a sync to get a new one.
                </>
              }
              action={
                <Button size="sm" trackingId="agents.settings.version" variant="outline" aria-label="Edit version" onClick={() => setEditor("version")}>
                  Edit
                </Button>
              }
            />
          </ActionList>
          <ActionList trackingId="agents.settings.danger" title="Danger zone" tone="danger">
            <ActionRow
              title="Delete agent"
              description="Deletes the agent. Its providers and sandbox are kept."
              action={
                <Button size="sm" trackingId="agents.settings.delete" variant="outline" className="text-destructive!" onClick={() => setRemoval(agent)}>
                  Delete agent
                </Button>
              }
            />
          </ActionList>
        </>
      )}
      {editor && (
        <Editor
          field={editor}
          initial={agent[editor]}
          onClose={() => setEditor(null)}
          onSave={async (value) => {
            setAgent((await send<{ agent: Agent }>(url, "PATCH", { [editor]: value })).agent);
            setError("");
            setEditor(null);
          }}
        />
      )}
      {removal && (
        <DeleteAgent
          url={url}
          shown={removal}
          onClose={() => setRemoval(null)}
          onDeleted={(name) => {
            window.sessionStorage.setItem("clawrium.agent-deleted", name);
            go(sandboxHref(agent.sandbox.identifier, "agents"));
          }}
        />
      )}
    </>
  );
}

// What each agent type accepts, as the kernel holds it. It ships with
// Clawrium, so there is nothing here to change.
function AcceptedProviders() {
  const [types, setTypes] = useState<AgentType[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    call<{ agent_types: AgentType[] }>("/api/agent-types")
      .then((body) => setTypes(body.agent_types))
      .catch((cause) => setError(reason(cause)));
  }, []);
  return (
    <Card trackingId="agents.card.accepted-providers" className="p-4">
      <CardHeading>Accepted provider types</CardHeading>
      <Problem message={error} />
      <KeyValueList trackingId="agents.key-value-list.accepted-providers">
        {types.map((kind) => (
          <KeyValueItem key={kind.type} label={<AgentKind type={kind.type} />}>
            {acceptedNames(kind)}
            {!kind.creatable && <span className="text-muted-foreground"> · cannot be created yet</span>}
          </KeyValueItem>
        ))}
      </KeyValueList>
    </Card>
  );
}

function AgentList({ view }: { view: "list" | "topology" }) {
  const [items, setItems] = useState<Agent[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    call<{ agents: Agent[] }>("/api/agents")
      .then((body) => setItems(body.agents))
      .catch((cause) => setError(reason(cause)));
  }, []);
  return (
    <>
      <PageHeader
        trackingId="agents.list.header"
        eyebrow="Fleet"
        title="Agents"
        description="An agent lives in one sandbox and uses providers to reach a model."
        actions={
          <Button trackingId="agents.list.create" variant="primary" icon={<Icon name="plus" size={16} trackingId="agents.icon.create" />} onClick={() => go("/agents/new/")}>
            Create agent
          </Button>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <TabNav trackingId="agents.tab-nav.views">
          <TabNavItem href="/agents/" active={view === "list"} trackingId="agents.tab.list">
            List
          </TabNavItem>
          <TabNavItem href="/agents/?view=topology" active={view === "topology"} trackingId="agents.tab.topology">
            Topology
          </TabNavItem>
        </TabNav>
        {view === "topology" && (
          <StatusLegend
            trackingId="agents.topology.legend"
            items={[
              { tone: "green", label: "Healthy" },
              { tone: "yellow", label: "Degraded" },
              { tone: "red", label: "Offline" },
            ]}
          />
        )}
      </div>
      <Problem message={error} />
      {view === "topology" ? (
        <Topology />
      ) : items ? (
        <DataTable
          trackingId="agents.list.table"
          data={items}
          columns={listColumns}
          searchPlaceholder="Search agents…"
          onRowClick={(agent) => go(href(agent.identifier))}
          emptyMessage="No agents yet. Create an agent to run it in a sandbox."
          density="compact"
          itemLabel={{ one: "agent", other: "agents" }}
        />
      ) : (
        !error && <p>Loading agents…</p>
      )}
      {view === "list" && <AcceptedProviders />}
    </>
  );
}

export default function AgentsPage() {
  const path = useSyncExternalStore(
    subscribeLocation,
    () => window.location.pathname,
    () => "/agents/",
  );
  const route = parseRoute(path);
  const view = useSyncExternalStore(
    subscribeLocation,
    () => (new URLSearchParams(window.location.search).get("view") === "topology" ? "topology" : "list"),
    () => "list" as const,
  );
  return (
    <PreviewShell className={styles.shell} title="Agents" active="/agents">
      {route.id && (
        <BackLink trackingId="agents.link.all" href="/agents/">All agents</BackLink>
      )}
      {route.create ? <CreateAgent /> : route.id ? <AgentDetail id={route.id} tab={route.tab} /> : <AgentList view={view} />}
    </PreviewShell>
  );
}
