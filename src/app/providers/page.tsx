"use client";
// The provider list, the add page and one provider's page, with its changes and
// its removal. A
// credential is only ever sent; no response holds one, so none can be shown.
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { type Check, ConnectionState, connectionWord, TestConnectionButton, testOnArrival, useConnectionTest } from "./connection";
import styles from "@/app/_components/narrow-shell.module.css";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Card } from "@/design-system/card";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { DataTable } from "@/design-system/data-table";
import { Field, FieldGroup } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { SegmentedControl } from "@/design-system/segmented-control";
import { Textarea } from "@/design-system/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";

type Model = {
  name: string;
  context_window: number;
  max_output_tokens: number;
  thinking_modes: string[];
  default: boolean;
};
type ProviderType = {
  type: string;
  label: string;
  credential: "file" | "api-key";
  default_model: string;
  models: Model[];
};
type Host = { name: string; display_name: string };
type Agent = { name: string; identifier: string; sandbox: string; state: string; state_reason: string; hosts: Host[] };
type Provider = {
  name: string;
  type: string;
  description: string;
  labels: Record<string, string>;
  default_model: string;
  credential_changed_at: string;
  models: Model[];
  agents: Agent[];
  check?: Check;
};

type SyncNeeded = { host: string; command: string };
type Changes = { credential?: string; model?: string; description?: string; labels?: unknown };

const maxCredential = 64 * 1024;
const stamp = (value: string) => new Date(value).toLocaleString();
const href = (name: string) => "/providers/" + encodeURIComponent(name) + "/";
const tokens = (value: number) => value.toLocaleString("en-US");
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
async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw Error(body.error || "Request failed (" + response.status + ").");
  }
  return response.json();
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

function parseLabels(text: string): unknown {
  try {
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    throw Error("Labels must be a JSON object.");
  }
}
const reason = (cause: unknown) => (cause instanceof Error ? cause.message : "The request failed.");
async function save(name: string, changes: Changes): Promise<{ provider: Provider; needs_sync: SyncNeeded[] }> {
  const response = await fetch("/api/providers/" + encodeURIComponent(name), {
    method: "PATCH",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(body.error || "Request failed (" + response.status + ").");
  return body;
}

const listColumns: ColumnDef<Provider>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => <a href={href(row.original.name)}>{row.original.name}</a>,
  },
  { accessorKey: "type", header: "Type" },
  { accessorKey: "default_model", header: "Default model" },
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
    cell: ({ row }) => (row.original.check ? stamp(row.original.check.checked_at) : "never"),
  },
  {
    accessorKey: "credential_changed_at",
    header: "Credential changed",
    cell: ({ row }) => stamp(row.original.credential_changed_at),
  },
];
const modelColumns: ColumnDef<Model>[] = [
  {
    accessorKey: "name",
    header: "Model",
    cell: ({ row }) => (
      <>
        {row.original.name}{" "}
        {row.original.default && <Badge trackingId="providers.model.default">Default</Badge>}
      </>
    ),
  },
  { accessorKey: "context_window", header: "Context window", cell: ({ row }) => tokens(row.original.context_window) },
  { accessorKey: "max_output_tokens", header: "Largest output", cell: ({ row }) => tokens(row.original.max_output_tokens) },
  { id: "thinking", header: "Thinking modes", accessorFn: (model) => model.thinking_modes.join(", ") },
];
const agentColumns: ColumnDef<Agent>[] = [
  {
    accessorKey: "name",
    header: "Agent",
    cell: ({ row }) => <a href={"/agents/" + encodeURIComponent(row.original.identifier) + "/"}>{row.original.name}</a>,
  },
  { accessorKey: "sandbox", header: "Sandbox" },
  { id: "state", header: "State", accessorFn: (agent) => (agent.state_reason ? `${agent.state} (${agent.state_reason})` : agent.state) },
];

function AddProvider() {
  const [types, setTypes] = useState<ProviderType[]>([]);
  const [chosen, setChosen] = useState("codex-chatgpt");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [labels, setLabels] = useState("");
  const [key, setKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [model, setModel] = useState("");
  const [picker, setPicker] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    read<{ provider_types: ProviderType[] }>("/api/provider-types", controller.signal)
      .then((body) => setTypes(body.provider_types))
      .catch(() => {
        if (!controller.signal.aborted) setError("Unable to load the provider types. Reload to retry.");
      });
    return () => controller.abort();
  }, []);
  const kind = types.find((candidate) => candidate.type === chosen);
  const defaultModel = model || kind?.default_model || "";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!kind) return;
    setError("");
    setBusy(true);
    try {
      const parsed = parseLabels(labels);
      if (kind.credential === "file" && !file) throw Error("Choose the sign-in file.");
      const credential = kind.credential === "file" ? await fileText(file!) : key;
      const response = await fetch("/api/providers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, type: kind.type, credential, model: defaultModel, description, labels: parsed }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(body.error || "Request failed (" + response.status + ").");
      if (kind.credential === "file") testOnArrival(body.provider.name);
      go(href(body.provider.name));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to add the provider.");
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        trackingId="providers.create.header"
        eyebrow="Providers"
        title="Add provider"
        description="Choose how Codex signs in, then give the credential. It is stored encrypted and never shown again."
      />
      <FieldGroup asChild>
        <form onSubmit={(event) => void submit(event)}>
          <SegmentedControl
            trackingId="providers.type.control"
            label="Provider type"
            className="self-start"
            value={chosen}
            onValueChange={(next) => {
              setChosen(next);
              setModel("");
              setKey("");
              setFile(null);
              setError("");
            }}
            options={[
              { value: "codex-chatgpt", label: "ChatGPT sign-in file" },
              { value: "codex-api-key", label: "API key" },
            ]}
          />
          <Field trackingId="providers.field.name" label="Name" htmlFor="provider-name">
            <Input id="provider-name" trackingId="providers.name.input" value={name} onChange={(event) => setName(event.target.value)} required />
          </Field>
          {kind?.credential === "api-key" ? (
            <Field trackingId="providers.field.key" label="API key" htmlFor="provider-key" hint="Checked with the service before the provider is added.">
              <Input id="provider-key" trackingId="providers.key.input" type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} required />
            </Field>
          ) : (
            <Field
              trackingId="providers.field.file"
              label="Sign-in file"
              htmlFor="provider-file"
              hint={file ? `File to send: ${file.name} (${file.size} bytes)` : "The auth.json that Codex writes when you sign in with ChatGPT."}
            >
              <Input id="provider-file" trackingId="providers.file.input" type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            </Field>
          )}
          <Field trackingId="providers.field.model" label="Default model" htmlFor="provider-model">
            <Button id="provider-model" trackingId="providers.model.choose" type="button" variant="outline" className="self-start" disabled={!kind} onClick={() => setPicker(true)}>
              {defaultModel || "Loading…"}
            </Button>
          </Field>
          <Field trackingId="providers.field.description" label="Description" htmlFor="provider-description">
            <Textarea id="provider-description" trackingId="providers.description.input" value={description} onChange={(event) => setDescription(event.target.value)} />
          </Field>
          <Field trackingId="providers.field.labels" label="Labels (JSON object)" htmlFor="provider-labels">
            <Input id="provider-labels" trackingId="providers.labels.input" value={labels} onChange={(event) => setLabels(event.target.value)} />
          </Field>
          {error && <Callout trackingId="providers.create.error" tone="danger" title={error} role="alert" />}
          <Button trackingId="providers.create.button" type="submit" className="self-start" disabled={busy || !kind}>
            {busy ? "Adding…" : "Add provider"}
          </Button>
        </form>
      </FieldGroup>
      {kind && picker && (
        <PickerDialog
          open
          onOpenChange={setPicker}
          trackingId="providers.model.picker"
          title="Choose the default model"
          items={kind.models.map((offered) => ({
            id: offered.name,
            label: offered.name,
            detail: `${tokens(offered.context_window)} context · ${tokens(offered.max_output_tokens)} output`,
          }))}
          onPick={(id) => {
            setModel(id);
            setPicker(false);
          }}
        />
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
          <DialogFooter>
            <Button trackingId="providers.edit.cancel" type="button" variant="outline" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button trackingId="providers.edit.save" type="submit" disabled={busy}>
              {confirmLabel}
            </Button>
          </DialogFooter>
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
      title="Replace credential"
      note="The new credential is checked like a new provider’s. If it is refused, the previous one stays in use."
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
          hint={file ? `File to send: ${file.name} (${file.size} bytes)` : "The auth.json that Codex writes when you sign in with ChatGPT."}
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
  const [shown] = useState(() => ({
    description: provider.description,
    labels: JSON.stringify(provider.labels),
  }));
  const [description, setDescription] = useState(shown.description);
  const [labels, setLabels] = useState(shown.labels);
  return (
    <EditDialog
      title="Edit description and labels"
      note="Nothing changes on any host."
      confirmLabel="Save"
      changes={async () => {
        const changes: Changes = {};
        if (description !== shown.description) changes.description = description;
        if (labels !== shown.labels) changes.labels = parseLabels(labels);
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
      <Field trackingId="providers.field.new-labels" label="Labels (JSON object)" htmlFor="provider-new-labels">
        <Input id="provider-new-labels" trackingId="providers.edit.labels" value={labels} onChange={(event) => setLabels(event.target.value)} />
      </Field>
    </EditDialog>
  );
}

function ChangeModel({ provider, onClose, onSave }: EditProps) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <PickerDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      trackingId="providers.default-model.picker"
      title="Change default model"
      description={`Currently ${provider.default_model}. Hosts with agents that have this provider need a sync.`}
      confirmLabel="Change model"
      pending={busy}
      error={error}
      items={provider.models
        .filter((model) => !model.default)
        .map((model) => ({
          id: model.name,
          label: model.name,
          detail: `${tokens(model.context_window)} context · ${tokens(model.max_output_tokens)} output`,
        }))}
      onPick={(model) => {
        setError("");
        setBusy(true);
        onSave({ model }).catch((cause) => {
          setError(reason(cause));
          setBusy(false);
        });
      }}
    />
  );
}

// The hosts the sandboxes of these agents are installed on, each once.
const hostsOf = (agents: Agent[]) => [...new Map(agents.flatMap((agent) => agent.hosts).map((host) => [host.name, host])).values()];

// What the operator is told before confirming.
function removalNotice(agents: Agent[]) {
  if (!agents.length) return <span className="block">No agent uses it. Its credential is destroyed with it.</span>;
  const hosts = hostsOf(agents);
  return (
    <>
      <span className="block">These agents use it and become Failed:</span>
      {agents.map((agent) => (
        <span key={agent.identifier} className="block break-words">
          {agent.name} (sandbox {agent.sandbox})
        </span>
      ))}
      <span className="block">
        {hosts.length
          ? `Their sandboxes are installed on ${hosts.length} ${hosts.length === 1 ? "host" : "hosts"}: ${hosts.map((host) => host.display_name).join(", ")}. Nothing changes on a machine now. The credential stays on each host until the sandbox is synced there or uninstalled.`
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
  const url = "/api/providers/" + encodeURIComponent(shown.name);
  const confirm = async () => {
    setError("");
    setBusy(true);
    try {
      const response = await fetch(url, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          confirm_name: provider.name,
          agents: provider.agents.map((agent) => agent.identifier),
          hosts: hostsOf(provider.agents).map((host) => host.name),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok) return onRemoved(body.needs_sync);
      if (response.status === 409) {
        const latest = await read<{ provider: Provider }>(url, new AbortController().signal).catch(() => null);
        if (latest) setProvider(latest.provider);
      }
      throw Error(body.error || "Request failed (" + response.status + ").");
    } catch (cause) {
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      trackingId="providers.confirm-dialog.remove"
      tone="destructive"
      pending={busy}
      error={error}
      title={`Remove ${provider.name}?`}
      description={removalNotice(provider.agents)}
      confirmLabel="Remove provider"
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
          {host}: <code>{command}</code>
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
  const [removed, setRemoved] = useState(false);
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
  const [error, setError] = useState("");
  const openRemoval = async () => {
    setError("");
    try {
      const url = "/api/providers/" + encodeURIComponent(provider.name);
      setRemoval((await read<{ provider: Provider }>(url, new AbortController().signal)).provider);
    } catch (cause) {
      setError(reason(cause));
      onRefused();
    }
  };
  if (removed)
    return (
      <>
        <Callout trackingId="providers.detail.removed" tone="success" title={`Removed provider ${provider.name}.`} role="status" />
        <SyncNotice needed={needed} />
      </>
    );
  return (
    <>
      <PageHeader
        trackingId="providers.detail.header"
        eyebrow="Provider"
        title={provider.name}
        description={provider.description || "No description."}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button trackingId="providers.detail.replace" onClick={() => setEditing("credential")}>
              Replace credential
            </Button>
            <Button trackingId="providers.detail.edit" variant="outline" onClick={() => setEditing("details")}>
              Edit details
            </Button>
          </div>
        }
      />
      {error && <Callout trackingId="providers.detail.error" tone="danger" title={error} role="alert" />}
      <SyncNotice needed={needed} />
      <Card trackingId="providers.card.details" className="p-4">
        <KeyValueList trackingId="providers.key-value-list.details">
          <KeyValueItem className={stacked} label="Type">{provider.type}</KeyValueItem>
          <KeyValueItem className={stacked} label="Default model">{provider.default_model}</KeyValueItem>
          <KeyValueItem className={stacked} label="Labels">{labels.length ? labels.join(", ") : "None"}</KeyValueItem>
        </KeyValueList>
      </Card>
      <Card trackingId="providers.card.credential" className="grid gap-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold">Credential</h2>
          <TestConnectionButton testing={connection.testing} onClick={() => void connection.test()} />
        </div>
        <KeyValueList trackingId="providers.key-value-list.credential">
          <KeyValueItem className={stacked} label="Status">
            <span role="status">{connection.testing ? "Testing…" : <ConnectionState check={provider.check} />}</span>
          </KeyValueItem>
          <KeyValueItem className={stacked} label="Last checked">{provider.check ? stamp(provider.check.checked_at) : "never"}</KeyValueItem>
          {provider.check && !connection.testing && (
            <KeyValueItem className={stacked} label="Result">{provider.check.detail}</KeyValueItem>
          )}
          <KeyValueItem className={stacked} label="Credential changed">{stamp(provider.credential_changed_at)}</KeyValueItem>
        </KeyValueList>
        {connection.error && <Callout trackingId="providers.credential.error" tone="danger" title={connection.error} role="alert" />}
      </Card>
      <DataTable trackingId="providers.models.table" title="Models" data={provider.models} columns={modelColumns} searchable={false} itemLabel={{ one: "model", other: "models" }} headerActions={
        <Button trackingId="providers.detail.model" variant="outline" onClick={() => setEditing("model")}>
          Change default model
        </Button>
      } />
      <DataTable trackingId="providers.agents.table" title="Agents" data={provider.agents} columns={agentColumns} searchable={false} emptyMessage="No agents use this provider." itemLabel={{ one: "agent", other: "agents" }} />
      <ActionList trackingId="providers.detail.danger" title="Danger zone" tone="danger">
        <ActionRow
          title="Remove provider"
          description="Destroys the provider and its credential. Agents that use it stay and become Failed."
          action={
            <Button trackingId="providers.detail.remove" variant="destructive" onClick={() => void openRemoval()}>
              Remove provider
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
            setNeeded(hosts);
            setRemoval(null);
            setRemoved(true);
          }}
        />
      )}
      {editing === "credential" && <ReplaceCredential {...dialog} />}
      {editing === "model" && <ChangeModel {...dialog} />}
      {editing === "details" && <EditDetails {...dialog} />}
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
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (route.create) return;
    const controller = new AbortController();
    const load = route.name
      ? read<{ provider: Provider }>("/api/providers/" + encodeURIComponent(route.name), controller.signal).then((body) => setSelected(body.provider))
      : read<{ providers: Provider[] }>("/api/providers", controller.signal).then((body) => setItems(body.providers));
    load
      .then(() => setError(""))
      .catch((cause) => {
        if (controller.signal.aborted) return;
        setSelected(null);
        setError(cause instanceof Error ? cause.message : "Unable to load providers.");
      });
    return () => controller.abort();
  }, [route.create, route.name, reload]);

  return (
    <PreviewShell className={styles.shell} title="Providers" subtitle="Configuration" active="/providers">
      {error && !route.create && (
        <Callout
          trackingId="providers.load.error"
          tone="danger"
          title={error}
          role="alert"
          action={
            <Button trackingId="providers.load.retry" size="sm" onClick={() => setReload((count) => count + 1)}>
              Retry
            </Button>
          }
        />
      )}
      {route.create ? (
        <>
          <BackLink trackingId="providers.link.all" href="/providers/">All providers</BackLink>
          <AddProvider />
        </>
      ) : route.name ? (
        <>
          <BackLink trackingId="providers.link.all" href="/providers/">All providers</BackLink>
          {selected ? (
            <ProviderDetail key={selected.name} provider={selected} onChanged={setSelected} onRefused={() => setReload((count) => count + 1)} />
          ) : (
            !error && <p>Loading provider…</p>
          )}
        </>
      ) : (
        <>
          <PageHeader
            trackingId="providers.list.header"
            eyebrow="Configuration"
            title="Providers"
            description="A provider is one credential for a model service. Agents use providers."
            actions={
              <Button trackingId="providers.list.create" onClick={() => go("/providers/new/")}>
                Add provider
              </Button>
            }
          />
          {items ? (
            <DataTable
              trackingId="providers.list.table"
              data={items}
              columns={listColumns}
              searchPlaceholder="Search providers…"
              onRowClick={(provider) => go(href(provider.name))}
              emptyMessage="No providers yet."
              itemLabel={{ one: "provider", other: "providers" }}
            />
          ) : (
            !error && <p>Loading providers…</p>
          )}
        </>
      )}
    </PreviewShell>
  );
}
