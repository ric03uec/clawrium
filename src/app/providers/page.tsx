"use client";
// The provider list, the two steps of adding one, and one provider's page with
// its changes and its removal. A credential is only ever sent; no response holds
// one, so none can be shown.
import { printable } from "@/lib/printable";
import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { AgentState, call, kindName, reason, Refused, send, AgentKind } from "@/app/agents/shared";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { CardHeading } from "@/app/_components/design-system-pending/card-heading";
import { DescriptionCard } from "@/app/_components/design-system-pending/description-card";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { useFlash } from "@/app/_components/flash";
import { fromRows, LabelRows, toRows, type LabelRow } from "@/app/_components/design-system-pending/label-rows";
import { Select } from "@/app/_components/design-system-pending/select";
import { PreviewShell } from "@/app/_components/preview-shell";
import { formatTime } from "@/app/_components/time";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { AgentLogo } from "@/design-system/agent-logo";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { Field } from "@/design-system/field";
import { Icon } from "@/design-system/icon";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { Terminal } from "@/design-system/terminal";
import { Textarea } from "@/design-system/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/design-system/ui/dialog";
import { type Check, ConnectionState, connectionWord, TestConnectionButton, useConnectionTest } from "./connection";

type ProviderType = { type: string; credential: "file" | "api-key" };
type Host = { name: string; display_name: string };
type Agent = { name: string; identifier: string; type: string; sandbox: string; state: string; warning?: string; hosts: Host[] };
type Provider = {
  name: string;
  type: string;
  description: string;
  labels: Record<string, string>;
  default_model: string;
  created_at: string;
  credential_changed_at: string;
  agents: Agent[];
  not_applied: (Host & { sandbox: string })[];
  check?: Check;
};

type SyncNeeded = { host: string; command: string };
type Changes = { credential?: string; model?: string; description?: string; labels?: unknown };

const maxCredential = 64 * 1024;
const removedKey = "clawrium.provider-removed";
const href = (name: string) => "/providers/" + encodeURIComponent(name) + "/";
const url = (name: string) => "/api/providers/" + encodeURIComponent(name);
const go = (to: string) => location.assign(to);
// Label over value on a narrow screen, so values are not broken mid-word.
const stacked = "max-sm:grid-cols-1! max-sm:gap-1!";

function subscribeLocation(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
function parseRoute(path: string) {
  const parts = path.split("/").filter(Boolean);
  const index = parts.indexOf("providers");
  const segment = index < 0 ? "" : parts[index + 1] || "";
  let name = segment;
  try {
    name = decodeURIComponent(segment);
  } catch {
    // A malformed address is looked up as written and is not found.
  }
  return segment === "new" ? { create: true, name: "" } : { create: false, name };
}
// The file is sent exactly as it is; text that cannot be is refused.
async function fileText(file: File) {
  if (file.size > maxCredential) throw Error("The sign-in file is larger than 65536 bytes.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
  } catch {
    throw Error("The sign-in file is not a text file.");
  }
}
const save = (name: string, changes: Changes) =>
  send<{ provider: Provider; needs_sync: SyncNeeded[] }>(url(name), "PATCH", changes);
const agentCount = (count: number) => (count === 1 ? "1 agent" : `${count} agents`);
const agentHref = (identifier: string) => "/agents/" + encodeURIComponent(identifier) + "/";
const sandboxHref = (name: string, tab = "overview") => `/sandboxes/${encodeURIComponent(name)}/${tab}/`;

const listColumns: ColumnDef<Provider>[] = [
  { accessorKey: "name", header: "Name", cell: ({ row }) => <a className="ds-link" href={href(row.original.name)}>{printable(row.original.name)}</a> },
  { id: "kind", header: "Provider", accessorFn: (provider) => kindName(provider.type) },
  { accessorKey: "default_model", header: "Default model", cell: ({ row }) => <CodeText>{printable(row.original.default_model)}</CodeText> },
  {
    id: "agents",
    header: "Agents",
    accessorFn: (provider) => provider.agents.length,
    cell: ({ row }) =>
      row.original.agents.length ? <a className="ds-link" href={href(row.original.name)}>{agentCount(row.original.agents.length)}</a> : "0 agents",
  },
  {
    id: "status",
    header: "Status",
    accessorFn: (provider) => connectionWord(provider.check),
    cell: ({ row }) => <ConnectionState check={row.original.check} />,
  },
  {
    id: "checked",
    header: "Last checked",
    accessorFn: (provider) => provider.check?.checked_at ?? "",
    cell: ({ row }) => formatTime(row.original.check?.checked_at, "Never"),
  },
  { accessorKey: "credential_changed_at", header: "Credential changed", cell: ({ row }) => formatTime(row.original.credential_changed_at) },
];
const agentColumns: ColumnDef<Agent>[] = [
  { accessorKey: "name", header: "Agent", cell: ({ row }) => <a className="ds-link" href={agentHref(row.original.identifier)}>{printable(row.original.name)}</a> },
  { accessorKey: "type", header: "Type", cell: ({ row }) => <AgentKind type={row.original.type} /> },
  { id: "state", header: "State", accessorFn: (agent) => (agent.warning ? "warning" : agent.state), cell: ({ row }) => <AgentState agent={row.original} /> },
  { accessorKey: "sandbox", header: "Sandbox", cell: ({ row }) => <a className="ds-link" href={sandboxHref(row.original.sandbox)}>{row.original.sandbox}</a> },
];

// What the pages add to each type the server offers: the mark of the service it
// is a credential for, how its use is billed and what a key of it looks like.
const kinds: Record<string, { logo: string; billing: string; placeholder?: string }> = {
  "codex-chatgpt": { logo: "codex", billing: "ChatGPT plan" },
  "codex-api-key": { logo: "codex", billing: "By usage" },
  "openrouter-api-key": { logo: "openrouter", billing: "By usage", placeholder: "sk-or-…" },
  "claude-api-key": { logo: "claude", billing: "By usage", placeholder: "sk-ant-…" },
};
// One empty list, so that a table is not handed new data on every render.
const noTypes: ProviderType[] = [];
const noProviders: Provider[] = [];
const credentialName = (provider: ProviderType) => (provider.credential === "file" ? "Sign-in file" : "API key");

// The types to choose from, one row for each the server offers.
function TypeTable({ types, emptyMessage, onSelect }: { types: ProviderType[]; emptyMessage: string; onSelect: (type: string) => void }) {
  const columns: ColumnDef<ProviderType>[] = [
    {
      id: "provider",
      header: "Provider",
      accessorFn: (provider) => kindName(provider.type),
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-2">
          <span aria-hidden="true" className="inline-flex">
            <AgentLogo trackingId="providers.create.logo" kind={kinds[row.original.type]?.logo ?? row.original.type} size={20} />
          </span>
          {kindName(row.original.type)}
        </span>
      ),
    },
    { id: "credential", header: "Credential", accessorFn: credentialName },
    { id: "billing", header: "Billing", accessorFn: (provider) => kinds[provider.type]?.billing ?? "—" },
    {
      id: "actions",
      header: "Actions",
      enableSorting: false,
      cell: ({ row }) => (
        <Button
          trackingId="providers.create.kind"
          type="button"
          variant="outline"
          size="sm"
          aria-label={`Select ${kindName(row.original.type)}`}
          onClick={() => onSelect(row.original.type)}
        >
          Select
        </Button>
      ),
    },
  ];
  return (
    <DataTable
      trackingId="providers.create.types"
      density="compact"
      searchable={false}
      data={types}
      columns={columns}
      emptyMessage={emptyMessage}
      itemLabel={{ one: "provider type", other: "provider types" }}
    />
  );
}

// Adding is two steps: the credential, whose connection test brings the models
// the service lists, then the default picked from them. The credential stays in
// this form between the two.
function AddProvider() {
  const [types, setTypes] = useState<ProviderType[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [key, setKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [tested, setTested] = useState<Check | null>(null);
  // A result for a form that has changed since it was asked for is dropped.
  const asked = useRef(0);
  const changed = () => {
    asked.current += 1;
    setTested(null);
    setModels([]);
    setModel("");
    setTesting(false);
    setError("");
  };
  useEffect(() => {
    call<{ provider_types: ProviderType[] }>("/api/provider-types")
      .then((body) => setTypes(body.provider_types))
      .catch(() => setError("Unable to load the provider types. Reload to retry."));
  }, []);
  const kind = types?.find((candidate) => candidate.type === chosen);
  const option = kinds[chosen];
  const byFile = kind?.credential === "file";
  const given = Boolean(byFile ? file : key.trim());
  const ready = Boolean(kind && name.trim() && given && model);
  const choose = (next: string) => {
    setChosen(next);
    setKey("");
    setFile(null);
    changed();
  };
  const input = async () => ({ type: kind!.type, credential: byFile ? await fileText(file!) : key });
  const test = async () => {
    changed();
    setTesting(true);
    const mine = asked.current;
    try {
      // The name lets a failed attempt to add this provider be recorded.
      const body = await send<{ check: Check; models: string[] }>("/api/provider-tests", "POST", { name, ...(await input()) });
      if (mine === asked.current) {
        setTested(body.check);
        setModels(body.models);
      }
    } catch (cause) {
      if (mine === asked.current) setError(reason(cause));
    } finally {
      if (mine === asked.current) setTesting(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!kind || !ready) return;
    setError("");
    setBusy(true);
    try {
      const body = await send<{ provider: Provider }>("/api/providers", "POST", { name, description, model, ...(await input()) });
      go(href(body.provider.name));
    } catch (cause) {
      const why = reason(cause);
      setError(why.includes("nothing was saved") ? why.charAt(0).toUpperCase() + why.slice(1) : `Nothing was saved: ${why}`);
      setBusy(false);
    }
  };
  return (
    <>
        {!kind ? (
          <div className="grid gap-4">
            <TypeTable
              types={types ?? noTypes}
              emptyMessage={types ? "The server offers no provider types." : error ? "Unable to load the provider types." : "Loading provider types…"}
              onSelect={choose}
            />
            {error && <Callout trackingId="providers.create.types-error" tone="danger" title={error} role="alert" />}
            <Button trackingId="providers.create.cancel" type="button" variant="ghost" className="justify-self-start" onClick={() => go("/providers/")}>
              Cancel
            </Button>
          </div>
        ) : (
          <Card trackingId="providers.card.create" className="p-4">
            <form className="grid gap-5" onSubmit={(event) => void submit(event)}>
              <p>
                Provider: <strong>{kindName(kind.type)}</strong>
              </p>
              <Field trackingId="providers.field.name" label="Name" htmlFor="provider-name" hint="Unique name for this provider. It cannot be changed.">
                <Input id="provider-name" trackingId="providers.name.input" placeholder="team-codex" value={name} onChange={(event) => setName(event.target.value)} required />
              </Field>
              {byFile ? (
                <>
                  <div className="grid gap-2">
                    <h2 className="text-sm font-medium">1. Sign in on your own machine</h2>
                    <Terminal
                      trackingId="providers.terminal.sign-in"
                      lines={[{ text: "codex login", prompt: true }, { text: "# writes the sign-in file to ~/.codex/auth.json", dim: true }]}
                    />
                  </div>
                  <Field
                    trackingId="providers.field.file"
                    label="2. Upload the sign-in file"
                    htmlFor="provider-file"
                    hint="Stored on the server and never shown. Treat it like a password."
                  >
                    <Input
                      id="provider-file"
                      trackingId="providers.file.input"
                      type="file"
                      onChange={(event) => {
                        changed();
                        setFile(event.target.files?.[0] ?? null);
                      }}
                    />
                  </Field>
                </>
              ) : (
                <Field trackingId="providers.field.key" label="API key" htmlFor="provider-key" hint="Verified before saving. Never shown.">
                  <Input
                    id="provider-key"
                    trackingId="providers.key.input"
                    type="password"
                    autoComplete="off"
                    placeholder={option?.placeholder ?? "sk-…"}
                    value={key}
                    onChange={(event) => {
                      changed();
                      setKey(event.target.value);
                    }}
                    required
                  />
                </Field>
              )}
              <Field
                trackingId="providers.field.model"
                label="Default model"
                htmlFor="provider-model"
                hint={models.length ? "As the service lists them. Can be changed later." : "Test the connection to get the models the service lists."}
              >
                <Select id="provider-model" value={model} disabled={!models.length} onChange={(event) => setModel(event.target.value)} required>
                  <option value="" disabled>
                    Choose a model
                  </option>
                  {models.map((offered) => (
                    <option key={offered} value={offered}>
                      {printable(offered)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field trackingId="providers.field.description" label="Description (optional)" htmlFor="provider-description">
                <Textarea id="provider-description" trackingId="providers.description.input" placeholder="Shared by the review agents" value={description} onChange={(event) => setDescription(event.target.value)} />
              </Field>
              {(testing || tested) && (
                <div className="flex flex-wrap items-center gap-3" role="status">
                  {testing || !tested ? (
                    <span>Testing…</span>
                  ) : (
                    <>
                      <ConnectionState check={tested} />
                      <span className="min-w-0 break-words">{tested.detail}</span>
                    </>
                  )}
                </div>
              )}
              {busy && <p role="status">Adding the provider…</p>}
              {error && <Callout trackingId="providers.create.error" tone="danger" title={error} role="alert" />}
              <DividedDialogFooter trackingId="providers.create.footer" className="sm:justify-between!">
                <Button trackingId="providers.create.back" type="button" variant="ghost" disabled={busy} onClick={() => choose("")}>
                  Back
                </Button>
                <span className="flex flex-col-reverse gap-2 sm:flex-row">
                  <Button trackingId="providers.create.test" type="button" variant="outline" disabled={busy || testing || !given} onClick={() => void test()}>
                    {testing ? "Testing…" : "Test connection"}
                  </Button>
                  <Button trackingId="providers.create.button" type="submit" variant="primary" disabled={busy || !ready}>
                    {busy ? "Adding…" : "Add provider"}
                  </Button>
                </span>
              </DividedDialogFooter>
            </form>
          </Card>
        )}
    </>
  );
}

// The frame of an edit dialog. A refusal is shown in it and it stays open.
function EditDialog({
  title,
  note,
  confirmLabel,
  changes,
  onClose,
  onSave,
  children,
}: {
  title: string;
  note: string;
  confirmLabel: string;
  changes: () => Promise<Changes>;
  onClose: () => void;
  onSave: (changes: Changes) => Promise<void>;
  children: React.ReactNode;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await onSave(await changes());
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
      <DialogContent trackingId="providers.dialog.edit">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{note}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="grid gap-4">
          {children}
          {error && <Callout trackingId="providers.edit.error" tone="danger" title={error} role="alert" />}
          <DividedDialogFooter trackingId="providers.edit.footer">
            <Button trackingId="providers.edit.cancel" type="button" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button trackingId="providers.edit.save" type="submit" variant="primary" disabled={busy}>
              {confirmLabel}
            </Button>
          </DividedDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type EditProps = { provider: Provider; onClose: () => void; onSave: (changes: Changes) => Promise<void> };

// The new credential is of the provider's type, so the type says how it is given.
function ReplaceCredential({ provider, onClose, onSave }: EditProps) {
  const [key, setKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const bySignInFile = provider.type === "codex-chatgpt";
  return (
    <EditDialog
      title={`Replace the credential of ${printable(provider.name)}`}
      note="The new credential is checked first. If it is refused, the current one stays in use."
      confirmLabel="Replace credential"
      changes={async () => {
        if (!bySignInFile) return { credential: key };
        if (!file) throw Error("Choose the sign-in file.");
        return { credential: await fileText(file) };
      }}
      onClose={onClose}
      onSave={onSave}
    >
      {bySignInFile ? (
        <Field
          trackingId="providers.field.new-file"
          label="Sign-in file"
          htmlFor="provider-new-file"
          hint="The auth.json file that codex login writes to ~/.codex."
        >
          <Input id="provider-new-file" trackingId="providers.replace.file" type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </Field>
      ) : (
        <Field trackingId="providers.field.new-key" label="API key" htmlFor="provider-new-key">
          <Input id="provider-new-key" trackingId="providers.replace.key" type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} required />
        </Field>
      )}
    </EditDialog>
  );
}

// Only what the operator changed is sent, so a change made elsewhere to the
// other field is kept.
function EditDetails({ provider, onClose, onSave }: EditProps) {
  const [shown] = useState(() => ({ description: provider.description, labels: toRows(provider.labels) }));
  const [description, setDescription] = useState(shown.description);
  const [labels, setLabels] = useState<LabelRow[]>(shown.labels);
  return (
    <EditDialog
      title="Edit description and labels"
      note="No host changes."
      confirmLabel="Save"
      changes={async () => {
        const changes: Changes = {};
        if (description !== shown.description) changes.description = description;
        if (JSON.stringify(labels) !== JSON.stringify(shown.labels)) changes.labels = fromRows(labels);
        return changes;
      }}
      onClose={onClose}
      onSave={async (changes) => {
        if (Object.keys(changes).length) await onSave(changes);
        else onClose();
      }}
    >
      <Field trackingId="providers.field.new-description" label="Description" htmlFor="provider-new-description">
        <Textarea id="provider-new-description" trackingId="providers.edit.description" value={description} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <LabelRows initial={shown.labels} onChange={setLabels} />
    </EditDialog>
  );
}

// No list of models is kept, so the new default is given by name.
function ChangeModel({ provider, onClose, onSave }: EditProps) {
  const [model, setModel] = useState(provider.default_model);
  return (
    <EditDialog
      title="Edit default model"
      note="Hosts with agents that use this provider need a sync."
      confirmLabel="Save"
      changes={async () => (model === provider.default_model ? {} : { model: model.trim() })}
      onClose={onClose}
      onSave={async (changes) => {
        if (Object.keys(changes).length) await onSave(changes);
        else onClose();
      }}
    >
      <Field
        trackingId="providers.field.new-model"
        label="Default model"
        htmlFor="provider-new-model"
        hint="The model's name as the service lists it. Test connection says whether the service lists it."
      >
        <Input id="provider-new-model" trackingId="providers.edit.model" value={model} onChange={(event) => setModel(event.target.value)} />
      </Field>
    </EditDialog>
  );
}

// The hosts the sandboxes of these agents are installed on, each once.
const hostsOf = (agents: Agent[]) => [...new Map(agents.flatMap((agent) => agent.hosts).map((host) => [host.name, host])).values()];

// What the operator is told before confirming.
function removalNotice(agents: Agent[]) {
  if (!agents.length) return <span className="block">No agent uses it. Its credential is deleted.</span>;
  const hosts = hostsOf(agents);
  return (
    <>
      <span className="block">Its credential is deleted. These agents use it and become Failed:</span>
      {agents.map((agent) => (
        <span key={agent.identifier} className="block break-words">
          {printable(agent.name)} (sandbox {agent.sandbox})
        </span>
      ))}
      <span className="block">
        {hosts.length
          ? `Their sandboxes are installed on ${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}: ${hosts.map((host) => host.display_name).join(", ")}. No host changes now. Each host keeps the credential until the sandbox is synced or uninstalled there.`
          : "Their sandboxes are installed on 0 hosts."}
      </span>
    </>
  );
}

// The confirmation keeps what it showed when it opened. If the kernel says that
// has changed, it shows the new scope and waits for a fresh decision.
function RemoveProvider({
  shown,
  onClose,
  onRemoved,
}: {
  shown: Provider;
  onClose: () => void;
  onRemoved: (needed: SyncNeeded[]) => void;
}) {
  const [provider, setProvider] = useState(shown);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setError("");
    setBusy(true);
    try {
      const body = await send<{ needs_sync: SyncNeeded[] }>(url(shown.name), "DELETE", {
        confirm_name: provider.name,
        agents: provider.agents.map((agent) => agent.identifier),
        hosts: hostsOf(provider.agents).map((host) => host.name),
      });
      onRemoved(body.needs_sync);
    } catch (cause) {
      if (cause instanceof Refused && cause.status === 409) {
        const latest = await call<{ provider: Provider }>(url(shown.name)).catch(() => null);
        if (latest) setProvider(latest.provider);
      }
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      destructive
      pending={busy}
      error={error}
      title={`Delete ${printable(provider.name)}?`}
      description={removalNotice(provider.agents)}
      confirmLabel="Delete provider"
      onCancel={onClose}
      onConfirm={() => void confirm()}
    />
  );
}

function SyncNotice({ needed }: { needed: SyncNeeded[] }) {
  if (!needed.length) return null;
  return (
    <Callout trackingId="providers.detail.needs-sync" tone="warning" title="Hosts need a sync" role="status">
      {needed.map(({ host, command }) => (
        <div key={command} className="break-words">
          {host}: <CodeText>{command}</CodeText>
        </div>
      ))}
    </Callout>
  );
}

function ProviderDetail({
  provider,
  onChanged,
  onRefused,
}: {
  provider: Provider;
  onChanged: (provider: Provider) => void;
  onRefused: () => void;
}) {
  // A refusal may mean another client changed the provider, so it is read again
  // once the dialog that shows the reason closes.
  const refused = useRef(false);
  const [editing, setEditing] = useState<"credential" | "model" | "details" | null>(null);
  const [needed, setNeeded] = useState<SyncNeeded[]>([]);
  const [removal, setRemoval] = useState<Provider | null>(null);
  const [error, setError] = useState("");
  const connection = useConnectionTest<Provider>(provider.name, onChanged);
  const labels = Object.entries(provider.labels).map(([k, v]) => k + "=" + v);
  const dialog = {
    provider,
    onClose: () => {
      setEditing(null);
      if (refused.current) onRefused();
      refused.current = false;
    },
    onSave: async (changes: Changes) => {
      const body = await save(provider.name, changes).catch((cause) => {
        refused.current = true;
        throw cause;
      });
      refused.current = false;
      onChanged(body.provider);
      // Nothing checked a replacement sign-in file, so test it once.
      if (changes.credential !== undefined && provider.type === "codex-chatgpt") void connection.test();
      // A change that needs no sync leaves an earlier notice standing.
      if (body.needs_sync.length) setNeeded(body.needs_sync);
      setEditing(null);
    },
  };
  const openRemoval = async () => {
    setError("");
    try {
      setRemoval((await call<{ provider: Provider }>(url(provider.name))).provider);
    } catch (cause) {
      setError(reason(cause));
      onRefused();
    }
  };
  const replaced = provider.credential_changed_at !== provider.created_at;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-muted-foreground" data-i7n-name="providers.detail.summary">
        <span>{kindName(provider.type)}</span>
        <span aria-hidden="true">·</span>
        <ConnectionState check={provider.check} />
      </div>
      {error && <Callout trackingId="providers.detail.error" tone="danger" title={error} role="alert" />}
      <SyncNotice needed={needed} />
      <DescriptionCard text={provider.description} onEdit={() => setEditing("details")}>
        {labels.length > 0 && <p className="break-words text-sm text-muted-foreground">Labels: {printable(labels.join(", "))}</p>}
      </DescriptionCard>
      <Card trackingId="providers.card.credential" className="gap-3 p-4">
        <div>
        <CardHeading>Credential</CardHeading>
        <KeyValueList trackingId="providers.key-value-list.credential">
          <KeyValueItem className={stacked} label="Kind">{kindName(provider.type)}</KeyValueItem>
          <KeyValueItem className={stacked} label="Stored">On the server. Never shown again.</KeyValueItem>
          <KeyValueItem className={stacked} label="Last replaced">
            {replaced ? formatTime(provider.credential_changed_at) : `Not since it was added, ${formatTime(provider.created_at)}`}
          </KeyValueItem>
          <KeyValueItem className={stacked} label="Last checked">{formatTime(provider.check?.checked_at, "Never")}</KeyValueItem>
          <KeyValueItem className={stacked} label="Result">
            <span role="status">{connection.testing ? "Testing…" : (provider.check?.detail ?? "Not tested yet.")}</span>
          </KeyValueItem>
          {provider.not_applied.length > 0 && (
            <KeyValueItem className={stacked} label="Not applied yet">
              <span className="grid gap-1">
                <span>
                  {provider.not_applied.length === 1 ? "1 host" : `${provider.not_applied.length} hosts`} may still have the previous credential. Sync to
                  replace it.
                </span>
                {provider.not_applied.map((host) => (
                  <a key={host.sandbox + host.name} className="ds-link" href={sandboxHref(host.sandbox, "hosts")}>
                    {host.sandbox} on {host.display_name}
                  </a>
                ))}
              </span>
            </KeyValueItem>
          )}
        </KeyValueList>
        </div>
        {connection.error && <Callout trackingId="providers.credential.error" tone="danger" title={connection.error} role="alert" />}
        <div>
          <TestConnectionButton testing={connection.testing} onClick={() => void connection.test()} />
        </div>
      </Card>
      <DataTable
        trackingId="providers.agents.table"
        title="Agents using this provider"
        data={provider.agents}
        columns={agentColumns}
        searchPlaceholder="Search agents…"
        emptyMessage="No agents use this provider. Add it on an agent's Providers tab."
        itemLabel={{ one: "agent", other: "agents" }}
      />
      <ActionList trackingId="providers.detail.actions" title="Actions">
        <ActionRow
          title="Replace credential"
          description="The new credential is checked first. Hosts that use it need a sync."
          action={
            <Button size="sm" trackingId="providers.detail.replace" variant="outline" onClick={() => setEditing("credential")}>
              Replace credential
            </Button>
          }
        />
        <ActionRow
          title="Default model"
          description={
            <>
              Currently <CodeText>{printable(provider.default_model)}</CodeText>. Changing it needs a host sync.
            </>
          }
          action={
            <Button size="sm" trackingId="providers.detail.model" variant="outline" aria-label="Edit default model" onClick={() => setEditing("model")}>
              Edit
            </Button>
          }
        />
      </ActionList>
      <ActionList trackingId="providers.detail.danger" title="Danger zone" tone="danger">
        <ActionRow
          title="Delete provider"
          description="Deletes the provider and its credential. Agents that use it are kept and become Failed."
          action={
            <Button size="sm" trackingId="providers.detail.remove" variant="outline" className="text-destructive!" onClick={() => void openRemoval()}>
              Delete provider
            </Button>
          }
        />
      </ActionList>
      {removal && (
        <RemoveProvider
          shown={removal}
          onClose={() => {
            setRemoval(null);
            onRefused();
          }}
          onRemoved={(hosts) => {
            sessionStorage.setItem(removedKey, JSON.stringify({ name: provider.name, needed: hosts }));
            go("/providers/");
          }}
        />
      )}
      {editing === "credential" && <ReplaceCredential {...dialog} />}
      {editing === "model" && <ChangeModel {...dialog} />}
      {editing === "details" && <EditDetails {...dialog} />}
    </>
  );
}

function ProviderList({ items, loading }: { items: Provider[] | null; loading: boolean }) {
  // Left by the page a removal returns from.
  const stored = useFlash(removedKey);
  const removed = stored ? (JSON.parse(stored) as { name: string; needed: SyncNeeded[] }) : null;
  return (
    <>
      {removed && (
        <>
          <Callout trackingId="providers.list.removed" tone="success" title={`Deleted provider ${printable(removed.name)}.`} role="status" />
          <SyncNotice needed={removed.needed} />
        </>
      )}
      <DataTable
        trackingId="providers.list.table"
        density="compact"
        data={items ?? noProviders}
        columns={listColumns}
        searchPlaceholder="Search providers…"
        onRowClick={(provider) => go(href(provider.name))}
        emptyMessage={items ? "No providers yet. Add a provider so agents can use a model." : loading ? "Loading providers…" : "Unable to load providers."}
        itemLabel={{ one: "provider", other: "providers" }}
        headerActions={
          <Button
            trackingId="providers.list.create"
            variant="primary"
            size="sm"
            icon={<Icon name="plus" size={16} trackingId="providers.icon.create" />}
            onClick={() => go("/providers/new/")}
          >
            Add provider
          </Button>
        }
      />
    </>
  );
}

export default function ProvidersPage() {
  const path = useSyncExternalStore(
    subscribeLocation,
    () => window.location.pathname,
    () => "/providers/",
  );
  const route = parseRoute(path);
  const [items, setItems] = useState<Provider[] | null>(null);
  const [selected, setSelected] = useState<Provider | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (route.create) return;
    let current = true;
    const load = route.name
      ? call<{ provider: Provider }>(url(route.name)).then((body) => current && setSelected(body.provider))
      : call<{ providers: Provider[] }>("/api/providers").then((body) => current && setItems(body.providers));
    load
      .then(() => {
        if (!current) return;
        setError("");
        setMissing(false);
      })
      .catch((cause) => {
        if (!current) return;
        setSelected(null);
        setMissing(cause instanceof Refused && cause.status === 404);
        setError(reason(cause));
      });
    return () => {
      current = false;
    };
  }, [route.create, route.name, reload]);

  return (
    <PreviewShell
      className={styles.shell}
      title="Providers"
      subtitle={
        route.create
          ? "Add provider"
          : !route.name
            ? undefined
            : selected
              ? printable(selected.name)
              : error
                ? missing
                  ? "Not found"
                  : "Unavailable"
                : "Loading…"
      }
      active="/providers"
    >
      {error && !route.create && (
        <Callout
          trackingId="providers.load.error"
          tone="danger"
          title={error}
          role="alert"
          action={
            <Button trackingId="providers.load.retry" size="sm" variant="outline" onClick={() => setReload((count) => count + 1)}>
              Retry
            </Button>
          }
        />
      )}
      {route.name && (
        <BackLink trackingId="providers.link.all" href="/providers/">All providers</BackLink>
      )}
      {route.create ? (
        <AddProvider />
      ) : route.name ? (
        selected ? (
          <ProviderDetail key={selected.name} provider={selected} onChanged={setSelected} onRefused={() => setReload((count) => count + 1)} />
        ) : (
          !error && <p>Loading provider…</p>
        )
      ) : (
        <ProviderList items={items} loading={!error} />
      )}
    </PreviewShell>
  );
}
