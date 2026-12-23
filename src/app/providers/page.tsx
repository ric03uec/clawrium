"use client";
// The provider list, the add page and one provider's page. A credential is only
// ever sent; no response holds one, so none can be shown.
import { FormEvent, useEffect, useState, useSyncExternalStore } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { Field, FieldGroup } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { SegmentedControl } from "@/design-system/segmented-control";
import { Textarea } from "@/design-system/textarea";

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
type Agent = { name: string; identifier: string; sandbox: string; state: string; state_reason: string };
type Provider = {
  name: string;
  type: string;
  description: string;
  labels: Record<string, string>;
  default_model: string;
  credential_changed_at: string;
  models: Model[];
  agents: Agent[];
};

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

const listColumns: ColumnDef<Provider>[] = [
  {
    accessorKey: "name",
    header: "Name",
    cell: ({ row }) => <a href={href(row.original.name)}>{row.original.name}</a>,
  },
  { accessorKey: "type", header: "Type" },
  { accessorKey: "default_model", header: "Default model" },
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
      let parsed: unknown = {};
      try {
        parsed = labels.trim() ? JSON.parse(labels) : {};
      } catch {
        throw Error("Labels must be a JSON object.");
      }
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

  const labels = Object.entries(selected?.labels ?? {}).map(([k, v]) => k + "=" + v);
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
          <a className="ds-link" href="/providers/">All providers</a>
          <AddProvider />
        </>
      ) : route.name ? (
        <>
          <a className="ds-link" href="/providers/">All providers</a>
          {selected ? (
            <>
              <PageHeader trackingId="providers.detail.header" eyebrow="Provider" title={selected.name} description={selected.description || "No description."} />
              <Card trackingId="providers.card.details" className="p-4">
                <KeyValueList trackingId="providers.key-value-list.details">
                  <KeyValueItem className={stacked} label="Type">{selected.type}</KeyValueItem>
                  <KeyValueItem className={stacked} label="Default model">{selected.default_model}</KeyValueItem>
                  <KeyValueItem className={stacked} label="Credential changed">{stamp(selected.credential_changed_at)}</KeyValueItem>
                  <KeyValueItem className={stacked} label="Labels">{labels.length ? labels.join(", ") : "None"}</KeyValueItem>
                </KeyValueList>
              </Card>
              <DataTable trackingId="providers.models.table" title="Models" data={selected.models} columns={modelColumns} searchable={false} itemLabel={{ one: "model", other: "models" }} />
              <DataTable trackingId="providers.agents.table" title="Agents" data={selected.agents} columns={agentColumns} searchable={false} emptyMessage="No agents use this provider." itemLabel={{ one: "agent", other: "agents" }} />
            </>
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
