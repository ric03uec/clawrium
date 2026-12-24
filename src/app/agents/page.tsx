"use client";
// The agent list, the create page and one agent's page with its Overview,
// Providers and Settings tabs. The kernel decides what
// an agent may be; these pages show its records and its refusals.
import { StatusChip } from "@/design-system/status-chip";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
import { Badge } from "@/design-system/badge";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { Eyebrow } from "@/design-system/eyebrow";
import { Field, FieldGroup } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Textarea } from "@/design-system/textarea";
import { call, DeleteAgent, reason, Refused, send, type Agent, type AgentType, type Held, type Host, type Provider, type Sandbox, type SyncNeeded } from "./shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";

type Editable = "name" | "version" | "description";
type Change = { add_providers?: string[]; remove_providers?: string[]; default_provider?: string };
type Tab = "overview" | "providers" | "settings";

const href = (identifier: string) => "/agents/" + encodeURIComponent(identifier) + "/";
const go = (to: string) => location.assign(to);
const stateText = (agent: { state: string; state_reason: string }) =>
  agent.state_reason ? `${agent.state} (${agent.state_reason})` : agent.state;
const hostSummary = (hosts: Host[]) =>
  ["installed", "installing", "configured", "failed"]
    .map((state) => [state, hosts.filter((host) => host.state === state).length] as const)
    .filter(([, count]) => count)
    .map(([state, count]) => `${count} ${state}`)
    .join(", ") || "No hosts";
// Label over value on a narrow screen, so values are not broken mid-word.
const stacked = "max-sm:grid-cols-1! max-sm:gap-1!";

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

const listColumns: ColumnDef<Agent>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => <a href={href(row.original.identifier)}>{row.original.name}</a>,
  },
  { accessorKey: "type", header: "Type" },
  {
    id: "state",
    header: "State",
    accessorFn: stateText,
    cell: ({ row, getValue }) =>
      row.original.warning ? (
        <span className="grid gap-1">
          <StatusChip trackingId="agents.status.warning" status="degraded" label="warning" />
          <span className="max-w-sm whitespace-normal break-words text-sm">{row.original.warning}</span>
        </span>
      ) : (
        String(getValue())
      ),
  },
  { id: "default", header: "Default provider", accessorFn: (agent) => agent.default_provider || "None" },
  { id: "sandbox", header: "Sandbox", accessorFn: (agent) => agent.sandbox.name },
  { id: "hosts", header: "Sandbox on hosts", accessorFn: (agent) => hostSummary(agent.hosts) },
];

// The providers of an agent, on its page and on the create page.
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
  onRemove: (name: string) => void;
  onAdd: () => void;
}) {
  const columns: ColumnDef<Held>[] = [
    {
      accessorKey: "name",
      header: "Provider",
      cell: ({ row }) => (
        // Badges go under the name on a narrow screen, so none is cut off.
        <div className="flex flex-col items-start gap-1 sm:flex-row sm:items-center">
          {row.original.name}
          {row.original.default && <Badge trackingId="agents.provider.default">Default</Badge>}
          {row.original.removed && <Badge trackingId="agents.provider.removed">Removed</Badge>}
        </div>
      ),
    },
    { accessorKey: "type", header: "Type" },
    {
      id: "actions",
      header: "Actions",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-2">
          {!row.original.default && !row.original.removed && (
            <Button trackingId="agents.provider.make-default" type="button" size="sm" variant="outline" disabled={busy} onClick={() => onDefault(row.original.name)}>
              Make default
            </Button>
          )}
          <Button trackingId="agents.provider.remove" type="button" size="sm" variant="outline" disabled={busy} onClick={() => onRemove(row.original.name)}>
            Take off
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
      searchable={false}
      emptyMessage="No providers yet."
      itemLabel={{ one: "provider", other: "providers" }}
      headerActions={
        <Button trackingId="agents.providers.add" type="button" disabled={busy} onClick={onAdd}>
          Add provider
        </Button>
      }
    />
  );
}

// Only providers the agent type accepts, and not already held, are offered.
function ProviderPicker({
  offered,
  onClose,
  onPick,
  pending,
}: {
  offered: Provider[];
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
      confirmLabel="Add"
      emptyMessage="No compatible providers are left to add."
      pending={pending}
      items={offered.map((provider) => ({ id: provider.name, label: provider.name, detail: provider.type }))}
      onPick={onPick}
    />
  );
}

async function compatible(type: string, held: string[]) {
  const [types, providers] = await Promise.all([
    call<{ agent_types: AgentType[] }>("/api/agent-types"),
    call<{ providers: Provider[] }>("/api/providers"),
  ]);
  const accepted = types.agent_types.find((candidate) => candidate.type === type)?.provider_types ?? [];
  return providers.providers.filter((provider) => accepted.includes(provider.type) && !held.includes(provider.name));
}

function CreateAgent() {
  const [types, setTypes] = useState<AgentType[]>([]);
  const [sandboxes, setSandboxes] = useState<Sandbox[]>([]);
  const [sandbox, setSandbox] = useState<Sandbox | null>(null);
  const [name, setName] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [held, setHeld] = useState<Provider[]>([]);
  const [chosen, setChosen] = useState("");
  const [picker, setPicker] = useState<"sandbox" | Provider[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call<{ agent_types: AgentType[] }>("/api/agent-types")
      .then((body) => setTypes(body.agent_types))
      .catch((cause) => setError(reason(cause)));
  }, []);
  const kind = types[0];
  // "Add agent" on a sandbox's page opens this page with that sandbox chosen.
  useEffect(() => {
    const wanted = new URLSearchParams(location.search).get("sandbox");
    if (!wanted || !kind) return;
    call<{ sandbox: Sandbox }>("/api/sandboxes/" + encodeURIComponent(wanted))
      .then(({ sandbox: found }) => {
        const held = found.agents.find((agent) => agent.type === kind.type);
        if (held) setError(`${found.name} already has a ${kind.label} agent: ${held.name}.`);
        else setSandbox(found);
      })
      .catch((cause) => setError(reason(cause)));
  }, [kind]);
  const occupant = (candidate: Sandbox) => candidate.agents.find((agent) => agent.type === kind?.type);
  const taken = (candidate: Sandbox) => `${candidate.name} already has a ${kind?.label} agent: ${occupant(candidate)?.name}.`;
  const defaultName = held.some((provider) => provider.name === chosen) ? chosen : (held[0]?.name ?? "");
  const openSandboxes = async () => {
    setError("");
    try {
      setSandboxes((await call<{ sandboxes: Sandbox[] }>("/api/sandboxes")).sandboxes);
      setPicker("sandbox");
    } catch (cause) {
      setError(reason(cause));
    }
  };
  const openProviders = async () => {
    setError("");
    try {
      setPicker(await compatible(kind.type, held.map((provider) => provider.name)));
    } catch (cause) {
      setError(reason(cause));
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!kind) return;
    if (!sandbox) {
      setError("Choose a sandbox.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      const body = await send<{ agent: Agent }>("/api/agents", "POST", {
        name,
        type: kind.type,
        sandbox: sandbox.identifier,
        version: version ?? kind.default_version,
        description,
        providers: held.map((provider) => provider.name),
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
        description="A Codex agent lives in one sandbox. It reaches a host when the sandbox is installed or synced there."
      />
      <FieldGroup asChild>
        <form onSubmit={(event) => void submit(event)}>
          <Field trackingId="agents.field.type" label="Type" htmlFor="agent-type">
            <Input id="agent-type" trackingId="agents.type.input" value={kind?.label ?? ""} readOnly />
          </Field>
          <Field trackingId="agents.field.sandbox" label="Sandbox" htmlFor="agent-sandbox" hint="An agent cannot be moved to another sandbox later.">
            <Button id="agent-sandbox" trackingId="agents.sandbox.choose" type="button" variant="outline" className="self-start" disabled={!kind} onClick={() => void openSandboxes()}>
              {sandbox?.name ?? "Choose sandbox"}
            </Button>
          </Field>
          <Field trackingId="agents.field.name" label="Name" htmlFor="agent-name">
            <Input id="agent-name" trackingId="agents.name.input" value={name} onChange={(event) => setName(event.target.value)} required />
          </Field>
          <Field trackingId="agents.field.version" label="Version" htmlFor="agent-version">
            <Input id="agent-version" trackingId="agents.version.input" value={version ?? kind?.default_version ?? ""} onChange={(event) => setVersion(event.target.value)} />
          </Field>
          <Field trackingId="agents.field.description" label="Description" htmlFor="agent-description">
            <Textarea id="agent-description" trackingId="agents.description.input" value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <ProviderTable
            held={held.map((provider) => ({ ...provider, default: provider.name === defaultName }))}
            busy={busy || !kind}
            onAdd={() => void openProviders()}
            onDefault={setChosen}
            onRemove={(gone) => setHeld(held.filter((provider) => provider.name !== gone))}
          />
          <Problem message={error} />
          <Button trackingId="agents.create.button" type="submit" className="self-start" disabled={busy || !kind}>
            {busy ? "Creating…" : "Create agent"}
          </Button>
        </form>
      </FieldGroup>
      {picker === "sandbox" && (
        <PickerDialog
          open
          onOpenChange={(open) => {
            if (!open) setPicker(null);
          }}
          trackingId="agents.sandbox.picker"
          title="Choose the sandbox"
          emptyMessage="No sandboxes yet."
          items={sandboxes.map((candidate) => ({
            id: candidate.identifier,
            label: candidate.name,
            detail: occupant(candidate) ? "Cannot be chosen: " + taken(candidate) : candidate.identifier,
          }))}
          onPick={(id) => {
            const picked = sandboxes.find((candidate) => candidate.identifier === id)!;
            setPicker(null);
            if (occupant(picked)) setError(taken(picked));
            else setSandbox(picked);
          }}
        />
      )}
      {Array.isArray(picker) && (
        <ProviderPicker
          offered={picker}
          pending={false}
          onClose={() => setPicker(null)}
          onPick={(added) => {
            setHeld([...held, picker.find((provider) => provider.name === added)!]);
            setPicker(null);
          }}
        />
      )}
    </>
  );
}

// What a host still has to be told. The sync command is the same the kernel
// names in its reply to a change.
function SyncNotice({ needed }: { needed: SyncNeeded[] }) {
  if (!needed.length) return null;
  return (
    <Callout trackingId="agents.callout.needs-sync" tone="warning" title="Hosts need a sync" role="status">
      {needed.map(({ host, command }) => (
        <div key={host} className="break-words">
          {host}: <code>{command}</code>
        </div>
      ))}
    </Callout>
  );
}
const waiting = (agent: Agent): SyncNeeded[] =>
  agent.hosts
    .filter((host) => host.state === "configured")
    .map((host) => ({ host: host.name, command: `clawctl sandbox sync ${agent.sandbox.identifier} --host ${host.name}` }));

const editors: Record<Editable, { title: string; label: string; note: string }> = {
  name: { title: "Rename agent", label: "Name", note: "The identifier stays the same and no host needs a sync." },
  version: { title: "Change version", label: "Version", note: "Each host where the sandbox is installed needs a sync to get it." },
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
          <DialogFooter>
            <Button trackingId="agents.editor.cancel" type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button trackingId="agents.editor.save" type="submit" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AgentDetail({ id, tab }: { id: string; tab: Tab }) {
  const [agent, setAgent] = useState<Agent | null>(null);
  const [offered, setOffered] = useState<Provider[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<Editable | null>(null);
  const [removal, setRemoval] = useState<Agent | null>(null);
  const [deleted, setDeleted] = useState<{ name: string; needed: SyncNeeded[] } | null>(null);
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
  if (deleted)
    return (
      <>
        <Callout trackingId="agents.callout.deleted" tone="success" title={`Deleted agent ${deleted.name}.`} role="status" />
        <SyncNotice needed={deleted.needed} />
      </>
    );
  if (!agent) return error ? <Problem message={error} /> : <p>Loading agent…</p>;
  const tabHref = (to: Tab) => href(agent.identifier) + to + "/";
  return (
    <>
      <PageHeader trackingId="agents.detail.header" eyebrow="Agent" title={agent.name} description={`${agent.identifier} · ${stateText(agent)}`} />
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
      <SyncNotice needed={waiting(agent)} />
      {tab === "overview" && (
        <>
          <Problem message={error} />
          <Card trackingId="agents.card.description" className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Eyebrow trackingId="agents.eyebrow.description" tone="muted">
                Description
              </Eyebrow>
              <Button trackingId="agents.overview.edit-description" size="sm" variant="ghost" onClick={() => setEditor("description")}>
                Edit description
              </Button>
            </div>
            <p className="break-words">{agent.description || "No description."}</p>
          </Card>
          <Card trackingId="agents.card.details" className="p-4">
            <KeyValueList trackingId="agents.key-value-list.details">
              <KeyValueItem className={stacked} label="Identifier">{agent.identifier}</KeyValueItem>
              <KeyValueItem className={stacked} label="Type">{agent.type}</KeyValueItem>
              <KeyValueItem className={stacked} label="Version">{agent.version}</KeyValueItem>
              <KeyValueItem className={stacked} label="State">
                {agent.warning ? (
                  <span className="grid gap-1">
                    <StatusChip trackingId="agents.status.warning" status="degraded" label="warning" />
                    <span>{agent.warning}</span>
                  </span>
                ) : (
                  stateText(agent)
                )}
              </KeyValueItem>
              <KeyValueItem className={stacked} label="Sandbox">
                <a href={"/sandboxes/" + encodeURIComponent(agent.sandbox.identifier) + "/overview/"}>{agent.sandbox.name}</a>
              </KeyValueItem>
              <KeyValueItem className={stacked} label="Default provider">{agent.default_provider || "None"}</KeyValueItem>
              <KeyValueItem className={stacked} label="Sandbox on hosts">{hostSummary(agent.hosts)}</KeyValueItem>
            </KeyValueList>
          </Card>
        </>
      )}
      {tab === "providers" && (
        <>
          {agent.providers.length === 0 && (
            <Callout trackingId="agents.callout.no-provider" tone="warning" title="This agent has no provider" role="status">
              It cannot reach a model until you add one.
            </Callout>
          )}
          {agent.state === "failed" && (
            <Callout trackingId="agents.callout.failed" tone="danger" title={`Failed: ${agent.state_reason}`} role="status">
              Take each removed provider off the agent to recover it.
            </Callout>
          )}
          <Problem message={error} />
          <ProviderTable
            held={agent.providers}
            busy={busy}
            onAdd={() => void openProviders()}
            onDefault={(name) => void change({ default_provider: name })}
            onRemove={(name) => void change({ remove_providers: [name] })}
          />
          {offered && (
            <ProviderPicker offered={offered} pending={busy} onClose={() => setOffered(null)} onPick={(name) => void change({ add_providers: [name] })} />
          )}
        </>
      )}
      {tab === "settings" && (
        <>
          <Problem message={error} />
          <ActionList trackingId="agents.settings.actions" title="Actions">
            <ActionRow
              title="Name"
              description={`Currently ${agent.name}. Renaming changes nothing on any host; the identifier stays.`}
              action={
                <Button trackingId="agents.settings.rename" onClick={() => setEditor("name")}>
                  Rename
                </Button>
              }
            />
            <ActionRow
              title="Version"
              description={`Currently ${agent.version}. A new version reaches a host at its next sync.`}
              action={
                <Button trackingId="agents.settings.version" onClick={() => setEditor("version")}>
                  Change version
                </Button>
              }
            />
          </ActionList>
          <ActionList trackingId="agents.settings.danger" title="Danger zone" tone="danger">
            <ActionRow
              title="Delete agent"
              description="Removes the agent from Clawrium. Its providers and its sandbox stay."
              action={
                <Button trackingId="agents.settings.delete" variant="destructive" onClick={() => setRemoval(agent)}>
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
          onDeleted={(name, needed) => {
            setRemoval(null);
            setDeleted({ name, needed });
          }}
        />
      )}
    </>
  );
}

function AgentList() {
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
          <Button trackingId="agents.list.create" onClick={() => go("/agents/new/")}>
            Create agent
          </Button>
        }
      />
      <Problem message={error} />
      {items ? (
        <DataTable
          trackingId="agents.list.table"
          data={items}
          columns={listColumns}
          searchPlaceholder="Search agents…"
          onRowClick={(agent) => go(href(agent.identifier))}
          emptyMessage="No agents yet."
          itemLabel={{ one: "agent", other: "agents" }}
        />
      ) : (
        !error && <p>Loading agents…</p>
      )}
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
  return (
    <PreviewShell className={styles.shell} title="Agents" subtitle="Fleet" active="/agents">
      {(route.create || route.id) && (
        <BackLink trackingId="agents.link.all" href="/agents/">All agents</BackLink>
      )}
      {route.create ? <CreateAgent /> : route.id ? <AgentDetail id={route.id} tab={route.tab} /> : <AgentList />}
    </PreviewShell>
  );
}
