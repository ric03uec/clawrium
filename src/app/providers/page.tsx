"use client";
// The provider list, the two steps of adding one, and one provider's page with
// its changes and its removal. A credential is only ever sent; no response holds
// one, so none can be shown.
import { FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { AgentState, call, kindName, reason, Refused, send } from "@/app/agents/shared";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import { fromRows, LabelRows, toRows, type LabelRow } from "@/app/_components/design-system-pending/label-rows";
import { Select } from "@/app/_components/design-system-pending/select";
import { PreviewShell } from "@/app/_components/preview-shell";
import { formatTime } from "@/app/_components/time";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { Eyebrow } from "@/design-system/eyebrow";
import { Field } from "@/design-system/field";
import { Icon } from "@/design-system/icon";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { Terminal } from "@/design-system/terminal";
import { Textarea } from "@/design-system/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/design-system/ui/dialog";
import { type Check, ConnectionState, connectionWord, TestConnectionButton, testOnArrival, useConnectionTest } from "./connection";

type Model = {
  name: string;
  context_window: number;
  max_output_tokens: number;
  thinking_modes: string[];
  input: string[];
  default: boolean;
};
type ProviderType = { type: string; credential: "file" | "api-key"; default_model: string; models: Model[] };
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
  models: Model[];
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
const tokens = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact" }).format(value);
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
  { accessorKey: "name", header: "Name", cell: ({ row }) => <a className="ds-link" href={href(row.original.name)}>{row.original.name}</a> },
  { id: "kind", header: "Provider", accessorFn: (provider) => kindName(provider.type) },
  { accessorKey: "default_model", header: "Default model", cell: ({ row }) => <CodeText>{row.original.default_model}</CodeText> },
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
const modelColumns: ColumnDef<Model>[] = [
  {
    accessorKey: "name",
    header: "Model",
    cell: ({ row }) => (
      <span className="inline-flex flex-wrap items-center gap-2">
        <CodeText>{row.original.name}</CodeText>
        {row.original.default && <Badge trackingId="providers.model.default">DEFAULT</Badge>}
      </span>
    ),
  },
  { accessorKey: "context_window", header: "Context window", cell: ({ row }) => `${tokens(row.original.context_window)} tokens` },
  { accessorKey: "max_output_tokens", header: "Max output", cell: ({ row }) => `${tokens(row.original.max_output_tokens)} tokens` },
  { id: "thinking", header: "Thinking mode", accessorFn: (model) => model.thinking_modes.join(", ") },
  { id: "input", header: "Input", accessorFn: (model) => model.input?.join(", ") || "—" },
];
const agentColumns: ColumnDef<Agent>[] = [
  { accessorKey: "name", header: "Agent", cell: ({ row }) => <a className="ds-link" href={agentHref(row.original.identifier)}>{row.original.name}</a> },
  { accessorKey: "type", header: "Type" },
  { id: "state", header: "State", accessorFn: (agent) => (agent.warning ? "warning" : agent.state), cell: ({ row }) => <AgentState agent={row.original} /> },
  { accessorKey: "sandbox", header: "Sandbox", cell: ({ row }) => <a className="ds-link" href={sandboxHref(row.original.sandbox)}>{row.original.sandbox}</a> },
];

const kinds = [
  {
    type: "codex-chatgpt",
    note: "Upload the sign-in file Codex writes when you sign in on your own machine. Uses your ChatGPT plan.",
  },
  { type: "codex-api-key", note: "Paste an OpenAI API key. Billed by usage." },
];

function AddProvider() {
  const [types, setTypes] = useState<ProviderType[]>([]);
  const [chosen, setChosen] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [key, setKey] = useState("");
  const [file, setFile] = useState<File | null>(null);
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
    setTesting(false);
    setError("");
  };
  useEffect(() => {
    call<{ provider_types: ProviderType[] }>("/api/provider-types")
      .then((body) => setTypes(body.provider_types))
      .catch(() => setError("Unable to load the provider types. Reload to retry."));
  }, []);
  const kind = types.find((candidate) => candidate.type === chosen);
  const byFile = kind?.credential === "file";
  const given = Boolean(byFile ? file : key.trim());
  const ready = Boolean(kind && name.trim() && given);
  const choose = (next: string) => {
    setChosen(next);
    setModel("");
    setKey("");
    setFile(null);
    changed();
  };
  const input = async () => ({
    type: kind!.type,
    credential: byFile ? await fileText(file!) : key,
    model: model || kind!.default_model,
  });
  const test = async () => {
    changed();
    setTesting(true);
    const mine = asked.current;
    try {
      const body = await send<{ check: Check }>("/api/provider-tests", "POST", await input());
      if (mine === asked.current) setTested(body.check);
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
      const body = await send<{ provider: Provider }>("/api/providers", "POST", { name, description, ...(await input()) });
      // Nothing has asked the service about this sign-in file yet, so its page does.
      if (byFile && !body.provider.check) testOnArrival(body.provider.name);
      go(href(body.provider.name));
    } catch (cause) {
      const why = reason(cause);
      setError(why.includes("nothing was saved") ? `The ${why.replace(/^the /, "")}` : `Nothing was saved: ${why}`);
      setBusy(false);
    }
  };
  return (
    <>
      <PageHeader
        trackingId="providers.create.header"
        eyebrow="Providers"
        title="Add provider"
        description="A provider is one credential for a model service. It is stored encrypted and never shown again."
      />
        {!kind ? (
          <div className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              {kinds.map((option) => (
                <Button
                  key={option.type}
                  trackingId="providers.create.kind"
                  type="button"
                  variant="outline"
                  className="h-auto! flex-col! items-start! justify-start! gap-2! whitespace-normal! p-5! text-left!"
                  disabled={!types.length}
                  onClick={() => choose(option.type)}
                >
                  <span className="text-base font-bold">{kindName(option.type)}</span>
                  <span className="font-normal text-muted-foreground">{option.note}</span>
                </Button>
              ))}
            </div>
            {error && <Callout trackingId="providers.create.types-error" tone="danger" title={error} role="alert" />}
            <p className="text-sm text-muted-foreground">Other providers come later.</p>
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
              <Field trackingId="providers.field.name" label="Name" htmlFor="provider-name" hint="How you refer to it. It cannot be changed later.">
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
                    hint="Stored on the server and never shown again. Treat it like a password."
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
                <Field trackingId="providers.field.key" label="API key" htmlFor="provider-key" hint="Checked with the service before anything is saved. Never shown again.">
                  <Input
                    id="provider-key"
                    trackingId="providers.key.input"
                    type="password"
                    autoComplete="off"
                    placeholder="sk-…"
                    value={key}
                    onChange={(event) => {
                      changed();
                      setKey(event.target.value);
                    }}
                    required
                  />
                </Field>
              )}
              <Field trackingId="providers.field.model" label="Default model" htmlFor="provider-model" hint="You can change it later.">
                <Select
                  id="provider-model"
                  value={model || kind.default_model}
                  onChange={(event) => {
                    changed();
                    setModel(event.target.value);
                  }}
                >
                  {kind.models.map((offered) => (
                    <option key={offered.name} value={offered.name}>
                      {offered.name}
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
              {busy && <p role="status">{byFile ? "Adding the provider…" : "Checking the key with the service…"}</p>}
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
      title={`Replace the credential of ${provider.name}`}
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
          hint="The auth.json that Codex writes to ~/.codex when you run codex login."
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
      note="Nothing changes on any host."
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
      <span className="block">Its credential is destroyed. These agents use it and become Failed:</span>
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
      title={`Remove ${provider.name}?`}
      description={removalNotice(provider.agents)}
      confirmLabel="Remove provider"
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
      <PageHeader
        trackingId="providers.detail.header"
        eyebrow="Providers"
        title={provider.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span>{kindName(provider.type)}</span>
            <span aria-hidden="true">·</span>
            <ConnectionState check={provider.check} />
          </span>
        }
      />
      {error && <Callout trackingId="providers.detail.error" tone="danger" title={error} role="alert" />}
      <SyncNotice needed={needed} />
      <Card trackingId="providers.card.description" className="bg-secondary! p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Eyebrow trackingId="providers.eyebrow.description" tone="muted">
            Description
          </Eyebrow>
          <Button
            trackingId="providers.detail.edit"
            size="sm"
            variant="ghost"
            icon={<PendingIcon name="pencil" size={16} trackingId="providers.icon.edit" />}
            onClick={() => setEditing("details")}
          >
            Edit
          </Button>
        </div>
        {provider.description ? <p className="break-words">{provider.description}</p> : <p className="text-muted-foreground">No description yet.</p>}
        {labels.length > 0 && <p className="break-words text-sm text-muted-foreground">Labels: {labels.join(", ")}</p>}
      </Card>
      <Card trackingId="providers.card.credential" className="grid gap-3 p-4">
        <Eyebrow trackingId="providers.eyebrow.credential" tone="muted">
          Credential
        </Eyebrow>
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
        {connection.error && <Callout trackingId="providers.credential.error" tone="danger" title={connection.error} role="alert" />}
        <div>
          <TestConnectionButton testing={connection.testing} onClick={() => void connection.test()} />
        </div>
      </Card>
      <DataTable
        trackingId="providers.models.table"
        title="Models"
        data={provider.models}
        columns={modelColumns}
        searchPlaceholder="Search models…"
        itemLabel={{ one: "model", other: "models" }}
      />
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
          description="The new one is checked first. Hosts that have it need a sync."
          action={
            <Button trackingId="providers.detail.replace" variant="outline" onClick={() => setEditing("credential")}>
              Replace credential
            </Button>
          }
        />
        <ActionRow
          title="Default model"
          description={
            <>
              Currently <CodeText>{provider.default_model}</CodeText>.
            </>
          }
          action={
            <Button trackingId="providers.detail.model" variant="outline" onClick={() => setEditing("model")}>
              Change default model
            </Button>
          }
        />
      </ActionList>
      <ActionList trackingId="providers.detail.danger" title="Danger zone" tone="danger">
        <ActionRow
          title="Remove provider"
          description="Destroys the provider and its credential. Agents that use it stay and become Failed."
          action={
            <Button trackingId="providers.detail.remove" variant="outline" className="text-destructive!" onClick={() => void openRemoval()}>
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
  // Read once, on the page a removal returns to.
  const [removed] = useState<{ name: string; needed: SyncNeeded[] } | null>(() => {
    if (typeof window === "undefined") return null;
    const stored = sessionStorage.getItem(removedKey);
    sessionStorage.removeItem(removedKey);
    return stored ? JSON.parse(stored) : null;
  });
  return (
    <>
      <PageHeader
        trackingId="providers.list.header"
        eyebrow="Fleet"
        title="Providers"
        description="A provider is one credential for a model service. Agents use providers."
        actions={
          <Button
            trackingId="providers.list.create"
            variant="primary"
            icon={<Icon name="plus" size={16} trackingId="providers.icon.create" />}
            onClick={() => go("/providers/new/")}
          >
            Add provider
          </Button>
        }
      />
      {removed && (
        <>
          <Callout trackingId="providers.list.removed" tone="success" title={`Removed provider ${removed.name}.`} role="status" />
          <SyncNotice needed={removed.needed} />
        </>
      )}
      {items ? (
        <DataTable
          trackingId="providers.list.table"
          density="compact"
          data={items}
          columns={listColumns}
          searchPlaceholder="Search providers…"
          onRowClick={(provider) => go(href(provider.name))}
          emptyMessage="No providers yet. A provider is one credential for a model service; add one so agents can reach a model."
          itemLabel={{ one: "provider", other: "providers" }}
        />
      ) : (
        loading && <p>Loading providers…</p>
      )}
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
    let current = true;
    const load = route.name
      ? call<{ provider: Provider }>(url(route.name)).then((body) => current && setSelected(body.provider))
      : call<{ providers: Provider[] }>("/api/providers").then((body) => current && setItems(body.providers));
    load
      .then(() => current && setError(""))
      .catch((cause) => {
        if (!current) return;
        setSelected(null);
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
      subtitle={route.create ? "Add provider" : route.name || "All providers"}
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
      {(route.create || route.name) && (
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
