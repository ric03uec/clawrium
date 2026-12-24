"use client";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { call, DeleteAgent, reason, type Agent, type AgentType } from "@/app/agents/shared";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";
import { Callout } from "@/design-system/callout";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { DataTable } from "@/design-system/data-table";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { PickerDialog } from "@/design-system/picker-dialog";
import { StatusChip } from "@/design-system/status-chip";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Terminal } from "@/design-system/terminal";
import { Textarea } from "@/design-system/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";
type Host = {
  name: string;
  display_name?: string;
  address?: string;
  state: string;
  reason?: string;
  warning?: string;
  installed_at?: string;
};
type Sandbox = {
  name: string;
  identifier: string;
  description: string;
  labels: Record<string, string>;
  max_install_count: number;
  user: string;
  key_fingerprint: string;
  key_generated_at?: string;
  created_at?: string;
  hosts: Host[];
  agents?: SandboxAgent[];
};
type SandboxAgent = {
  name: string;
  identifier: string;
  type: string;
  state: string;
  state_reason: string;
  default_provider: string;
};
const agentColumns: ColumnDef<SandboxAgent>[] = [
  {
    accessorKey: "name",
    header: "Agent",
    cell: ({ row }) => (
      <a href={"/agents/" + encodeURIComponent(row.original.identifier) + "/"}>
        {row.original.name}
      </a>
    ),
  },
  { accessorKey: "type", header: "Type" },
  {
    id: "state",
    header: "State",
    accessorFn: (a) =>
      a.state_reason ? `${a.state} (${a.state_reason})` : a.state,
  },
  {
    id: "default",
    header: "Default provider",
    accessorFn: (a) => a.default_provider || "None",
  },
];
type Form = {
  name: string;
  description: string;
  maximum: string;
  labels: string;
};
type Operation = {
  id: string;
  host: string;
  type: string;
  status: string;
  reason?: string;
  lines?: string[];
};
type Removal =
  | { kind: "uninstall"; host: Host }
  | { kind: "delete"; identifier: string; name: string; hosts: string[]; agents: string[] };
const blank: Form = { name: "", description: "", maximum: "", labels: "" };
function subscribeLocation(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
function parseRoute(path: string) {
  const parts = path.split("/").filter(Boolean);
  const index = parts.indexOf("sandboxes");
  const identifier =
    index < 0 ? "" : decodeURIComponent(parts[index + 1] || "");
  const tab = ["overview", "agents", "hosts", "settings"].includes(parts[index + 2])
    ? parts[index + 2]
    : "overview";
  const create = identifier === "new" && !parts[index + 2];
  return {
    id: create ? "" : identifier,
    tab,
    create,
  };
}
const stamp = (x?: string) =>
  x ? new Date(x).toLocaleString() : "Not recorded";
const href = (id: string, tab = "overview") =>
  "/sandboxes/" + encodeURIComponent(id) + "/" + tab + "/";
const summary = (hs: Host[]) =>
  hs.length
    ? Object.entries(
        hs.reduce<Record<string, number>>(
          (a, h) => ({ ...a, [h.state]: (a[h.state] || 0) + 1 }),
          {},
        ),
      )
        .map(([s, n]) => n + " " + s)
        .join(" · ")
    : "No hosts";
async function message(r: Response) {
  const x = await r.json().catch(() => ({}));
  return x.error || x.message || "Request failed (" + r.status + ").";
}
export default function SandboxesPage() {
  const path = useSyncExternalStore(
    subscribeLocation,
    () => window.location.pathname,
    () => "/sandboxes/",
  );
  const route = parseRoute(path);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<Sandbox[]>([]),
    [selected, setSelected] = useState<Sandbox | null>(null),
    [form, setForm] = useState<Form>(blank),
    [defaultMax, setDefaultMax] = useState<number | null>(null),
    [hosts, setHosts] = useState<
      {
        name: string;
        display_name?: string;
        address?: string;
        readiness?: string;
      }[]
    >([]),
    [picker, setPicker] = useState(false),
    [operations, setOperations] = useState<Operation[]>([]),
    [expanded, setExpanded] = useState<string | null>(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [remove, setRemove] = useState<Removal | null>(null),
    [removeError, setRemoveError] = useState("");
  const [editor, setEditor] = useState<"rename" | "count" | "metadata" | null>(
    null,
  );
  const [editorValue, setEditorValue] = useState("");
  const [metadata, setMetadata] = useState({ description: "", labels: "" });
  const [editorError, setEditorError] = useState("");
  const [confirmKeys, setConfirmKeys] = useState(false);
  const [agentTypes, setAgentTypes] = useState<AgentType[]>([]);
  const [agentRemoval, setAgentRemoval] = useState<Agent | null>(null);
  useEffect(() => {
    if (route.tab !== "agents") return;
    call<{ agent_types: AgentType[] }>("/api/agent-types")
      .then((body) => setAgentTypes(body.agent_types))
      .catch((cause) => setError(reason(cause)));
  }, [route.tab]);
  // The confirmation names the hosts, so it starts from the agent as it is now.
  const openAgentRemoval = useCallback(async (identifier: string) => {
    setError("");
    setNotice("");
    try {
      setAgentRemoval((await call<{ agent: Agent }>("/api/agents/" + encodeURIComponent(identifier))).agent);
    } catch (cause) {
      setError(reason(cause));
    }
  }, []);
  const agentRowColumns = useMemo<ColumnDef<SandboxAgent>[]>(
    () => [
      ...agentColumns,
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <Button trackingId="sandboxes.agents.delete" size="sm" variant="destructive" onClick={() => void openAgentRemoval(row.original.identifier)}>
            Delete
          </Button>
        ),
      },
    ],
    [openAgentRemoval],
  );
  useEffect(() => {
    const controller = new AbortController();
    const options = {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    } as const;
    let timer: number;
    async function read() {
      try {
        if (route.create) {
          const response = await fetch("/api/settings", options);
          if (!response.ok)
            throw Error("Unable to load the default max install count.");
          const settings = await response.json();
          if (!controller.signal.aborted)
            setDefaultMax(settings.default_max_install_count);
        } else if (route.id) {
          const endpoint = "/api/sandboxes/" + encodeURIComponent(route.id);
          const response = await fetch(endpoint, options);
          if (response.status === 404) {
            if (!controller.signal.aborted) {
              setSelected(null);
              setOperations([]);
            }
            throw Error("Sandbox not found. It may have been deleted.");
          }
          if (!response.ok)
            throw Error("Unable to load sandbox details. Please retry.");
          const { sandbox } = await response.json();
          if (!controller.signal.aborted) setSelected(sandbox);
          if (route.tab === "hosts") {
            const logs = await fetch(endpoint + "/logs", options);
            if (!logs.ok)
              throw Error("Unable to load operation logs. Please retry.");
            const history = await logs.json();
            if (!controller.signal.aborted) setOperations(history.operations);
          }
        } else {
          const response = await fetch("/api/sandboxes", options);
          if (!response.ok)
            throw Error("Unable to load sandboxes. Please retry.");
          const result = await response.json();
          if (!controller.signal.aborted) setItems(result.sandboxes);
        }
        if (!controller.signal.aborted) setLoadError("");
      } catch (cause) {
        if (!controller.signal.aborted)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Unable to load sandboxes. Please retry.",
          );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(read, 1000);
        }
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [route.create, route.id, route.tab, reload]);
  const go = (x: string) => location.assign(x);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const n = form.maximum.trim();
    if (n && (!Number.isInteger(+n) || +n < 1)) {
      setError("Max install count must be a whole number of 1 or more.");
      return;
    }
    let labels = {};
    try {
      labels = form.labels ? JSON.parse(form.labels) : {};
    } catch {
      setError("Labels must be a JSON object.");
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/sandboxes", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          description: form.description,
          labels,
          ...(n ? { max_install_count: +n } : {}),
        }),
      });
      if (!r.ok) throw Error(await message(r));
      const s = (await r.json()).sandbox;
      go(href(s.identifier));
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to save sandbox.");
    } finally {
      setBusy(false);
    }
  };
  const run = useCallback(
    async (kind: "install" | "sync" | "uninstall", host: string) => {
      if (!selected) return false;
      setError("");
      setBusy(true);
      try {
        const r = await fetch(
          "/api/sandboxes/" +
            encodeURIComponent(selected.identifier) +
            "/" +
            kind,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ host }),
          },
        );
        if (!r.ok) throw Error(await message(r));
        const op = (await r.json()).operation;
        setOperations((current) => [
          op,
          ...current.filter((item) => item.id !== op.id),
        ]);
        setExpanded(op.id);
        setNotice(
          kind[0].toUpperCase() +
            kind.slice(1) +
            " operation " +
            op.id +
            " started.",
        );
        if (kind === "uninstall") setRemove(null);
        return true;
      } catch (x) {
        const reason =
          x instanceof Error ? x.message : "Unable to " + kind + " sandbox.";
        if (kind === "uninstall") setRemoveError(reason);
        else setError(reason);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [selected],
  );
  const openPicker = async () => {
    setError("");
    try {
      const r = await fetch("/api/hosts", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok) throw Error(await message(r));
      setHosts((await r.json()).hosts || []);
      setPicker(true);
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to find ready hosts.");
    }
  };
  const keys = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(selected.identifier),
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replace_keys: true }),
        },
      );
      if (!r.ok) throw Error(await message(r));
      setSelected((await r.json()).sandbox);
      setNotice("Sandbox keys replaced.");
      setConfirmKeys(false);
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to replace keys.");
    } finally {
      setBusy(false);
    }
  };
  const openEditor = (kind: "rename" | "count" | "metadata") => {
    if (!selected) return;
    setEditorError("");
    setEditor(kind);
    setEditorValue(
      kind === "rename" ? selected.name : String(selected.max_install_count),
    );
    setMetadata({
      description: selected.description,
      labels: JSON.stringify(selected.labels),
    });
  };
  const saveEditor = async () => {
    if (!selected || !editor) return;
    setEditorError("");
    let labels = selected.labels;
    if (
      editor === "count" &&
      (!Number.isInteger(Number(editorValue)) || Number(editorValue) < 1)
    ) {
      setEditorError("Enter a whole number of 1 or more.");
      return;
    }
    if (editor === "count" && Number(editorValue) < selected.hosts.length) {
      setEditorError(
        "The sandbox is on " +
          selected.hosts.length +
          " hosts. Uninstall it from some first.",
      );
      return;
    }
    if (editor === "metadata") {
      try {
        labels = metadata.labels.trim() ? JSON.parse(metadata.labels) : {};
      } catch {
        setEditorError("Labels must be a JSON object.");
        return;
      }
    }
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(selected.identifier),
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: editor === "rename" ? editorValue.trim() : selected.name,
            description:
              editor === "metadata"
                ? metadata.description
                : selected.description,
            labels,
            max_install_count:
              editor === "count"
                ? Number(editorValue)
                : selected.max_install_count,
          }),
        },
      );
      if (!r.ok) throw Error(await message(r));
      setSelected((await r.json()).sandbox);
      setNotice(
        editor === "rename"
          ? "Sandbox renamed."
          : editor === "count"
            ? "Max install count updated."
            : "Description and labels updated.",
      );
      setEditor(null);
    } catch (x) {
      setEditorError(
        x instanceof Error ? x.message : "Unable to save sandbox.",
      );
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!remove) return;
    setRemoveError("");
    if (remove.kind === "uninstall") {
      await run("uninstall", remove.host.name);
      return;
    }
    if (remove.kind !== "delete") return;
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(remove.identifier),
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirm_name: remove.name,
            hosts: remove.hosts,
            agents: remove.agents,
          }),
        },
      );
      if (!r.ok) {
        const reason = await message(r);
        if (r.status === 409) {
          const latest = await fetch(
            "/api/sandboxes/" + encodeURIComponent(remove.identifier),
            { credentials: "same-origin", cache: "no-store" },
          );
          if (latest.ok) {
            const sandbox = (await latest.json()).sandbox as Sandbox;
            setSelected(sandbox);
            setRemove({
              kind: "delete",
              identifier: sandbox.identifier,
              name: sandbox.name,
              hosts: sandbox.hosts.map((host) => host.name).sort(),
              agents: (sandbox.agents ?? []).map((agent) => agent.name),
            });
          }
        }
        throw Error(reason);
      }
      const result = await r.json();
      if (result.deleted !== true || result.name !== remove.name)
        throw Error("The server did not confirm sandbox deletion.");
      go("/sandboxes/");
    } catch (x) {
      setRemoveError(
        x instanceof Error ? x.message : "Unable to delete sandbox.",
      );
    } finally {
      setBusy(false);
    }
  };
  const cols = useMemo<ColumnDef<Sandbox>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <a href={href(row.original.identifier)}>{row.original.name}</a>
        ),
      },
      { accessorKey: "identifier", header: "Identifier" },
      {
        id: "hosts",
        header: "Hosts",
        accessorFn: (r) => summary(r.hosts),
        cell: ({ row }) => summary(row.original.hosts),
      },
      { accessorKey: "max_install_count", header: "Max install count" },
      {
        accessorKey: "created_at",
        header: "Created",
        cell: ({ row }) => stamp(row.original.created_at),
      },
    ],
    [],
  );
  const hostCols = useMemo<ColumnDef<Host>[]>(
    () => [
      {
        id: "host",
        header: "Host",
        accessorFn: (h) => h.display_name || h.name,
        cell: ({ row }) => (
          <strong>{row.original.display_name || row.original.name}</strong>
        ),
      },
      {
        accessorKey: "address",
        header: "Address",
        cell: ({ row }) => row.original.address || "Not recorded",
      },
      {
        accessorKey: "installed_at",
        header: "Last applied",
        cell: ({ row }) => stamp(row.original.installed_at),
      },
      {
        accessorKey: "state",
        header: "Status",
        cell: ({ row }) => (
          <StatusChip
            trackingId="sandboxes.status.host"
            status={
              row.original.state === "installed"
                ? "online"
                : row.original.state === "failed"
                  ? "error"
                  : "checking"
            }
            label={row.original.state}
          />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-2">
            <Button
              trackingId="sandboxes.host.sync"
              size="sm"
              disabled={busy}
              onClick={() => void run("sync", row.original.name)}
            >
              Sync
            </Button>
            {row.original.state === "failed" && (
              <Button
                trackingId="sandboxes.host.reinstall"
                size="sm"
                disabled={busy}
                onClick={() => void run("install", row.original.name)}
              >
                Reinstall on host
              </Button>
            )}
            <Button
              trackingId="sandboxes.host.uninstall"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() =>
                setRemove({ kind: "uninstall", host: row.original })
              }
            >
              Uninstall
            </Button>
            <Button
              trackingId="sandboxes.host.details"
              size="sm"
              variant="outline"
              onClick={() => setExpanded("host:" + row.original.name)}
            >
              Show details
            </Button>
          </div>
        ),
      },
    ],
    [busy, run],
  );
  const fields = (
    <>
      <Field
        trackingId="sandboxes.field.name"
        label="Name"
        htmlFor="sandbox-name"
      >
        <Input
          id="sandbox-name"
          trackingId="sandboxes.name.input"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          required
        />
      </Field>
      <Field
        trackingId="sandboxes.field.maximum"
        label="Max install count"
        htmlFor="sandbox-max"
      >
        <Input
          id="sandbox-max"
          trackingId="sandboxes.maximum.input"
          type="number"
          min="1"
          placeholder={
            defaultMax === null ? "System default" : String(defaultMax)
          }
          value={form.maximum}
          onChange={(e) => setForm({ ...form, maximum: e.target.value })}
        />
      </Field>
      <Field
        trackingId="sandboxes.field.description"
        label="Description"
        htmlFor="sandbox-description"
      >
        <Textarea
          id="sandbox-description"
          trackingId="sandboxes.description.input"
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </Field>
      <Field
        trackingId="sandboxes.field.labels"
        label="Labels (JSON object)"
        htmlFor="sandbox-labels"
      >
        <Input
          id="sandbox-labels"
          trackingId="sandboxes.labels.input"
          value={form.labels}
          onChange={(e) => setForm({ ...form, labels: e.target.value })}
        />
      </Field>
    </>
  );
  const messages = (
    <>
      {notice && (
        <Callout
          trackingId="sandboxes.callout.notice"
          tone="success"
          title={notice}
          role="status"
        />
      )}
      {error && !picker && !confirmKeys && (
        <Callout
          trackingId="sandboxes.callout.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
    </>
  );
  const atLimit = Boolean(
    selected && selected.hosts.length >= selected.max_install_count,
  );
  const available = (atLimit ? [] : hosts).filter(
    (h) =>
      h.readiness === "ready" &&
      h.name &&
      !selected?.hosts.some((x) => x.name === h.name),
  );
  const header = (
    <PageHeader
      trackingId="sandboxes.detail.header"
      eyebrow="Sandbox"
      title={selected?.name || "Sandboxes"}
      description={
        selected
          ? selected.identifier + " · " + summary(selected.hosts)
          : "Create a sandbox once, then install it on hosts later."
      }
    />
  );
  const pickerDialog = selected && (
    <PickerDialog
      open={picker}
      onOpenChange={setPicker}
      title={`Install ${selected.name} on a host`}
      description={
        atLimit
          ? "Max install count reached: " +
            selected.hosts.length +
            " of " +
            selected.max_install_count +
            "."
          : "Choose a ready host that does not already have this sandbox."
      }
      items={available.map((h) => ({
        id: h.name,
        label: h.display_name || h.name,
        detail: [h.address, h.readiness].filter(Boolean).join(" · "),
      }))}
      onPick={async (id) => {
        if (await run("install", id)) setPicker(false);
      }}
      confirmLabel="Install"
      emptyMessage={
        atLimit
          ? "Max install count reached: " +
            selected.hosts.length +
            " of " +
            selected.max_install_count +
            "."
          : "No ready hosts are available for this sandbox."
      }
      pending={busy}
      error={error}
      trackingId="sandboxes.install.picker"
    />
  );
  const createPage = (
    <>
      <PageHeader
        trackingId="sandboxes.create.header"
        eyebrow="Sandboxes"
        title="Create sandbox"
        description="Name the sandbox. Nothing is put on any host yet; you install it on hosts in the next step."
      />
      <form onSubmit={(e) => void submit(e)}>
        {fields}
        {messages}
        <Button
          trackingId="sandboxes.create.button"
          type="submit"
          disabled={busy}
        >
          {busy ? "Creating…" : "Create sandbox"}
        </Button>
      </form>
    </>
  );
  const overview = selected && (
    <>
      <Card trackingId="sandboxes.card.description" className="p-4">
        <div className="flex items-center justify-between gap-3">
          <Eyebrow trackingId="sandboxes.eyebrow.description" tone="muted">
            Description
          </Eyebrow>
          <Button
            trackingId="sandboxes.overview.edit-description"
            size="sm"
            variant="ghost"
            onClick={() => openEditor("metadata")}
          >
            Edit description
          </Button>
        </div>
        <p>{selected.description || "What this sandbox is for."}</p>
      </Card>
      <Card trackingId="sandboxes.card.details" className="p-4">
        <Eyebrow trackingId="sandboxes.eyebrow.details" tone="muted">
          Details
        </Eyebrow>
        <KeyValueList trackingId="sandboxes.key-value-list.details">
          <KeyValueItem label="Name">{selected.name}</KeyValueItem>
          <KeyValueItem label="Identifier">{selected.identifier}</KeyValueItem>
          <KeyValueItem label="User on hosts">{selected.user}</KeyValueItem>
          <KeyValueItem label="SSH key">
            {selected.key_fingerprint +
              " — generated " +
              stamp(selected.key_generated_at)}
          </KeyValueItem>
          <KeyValueItem label="Hosts">
            <a href={href(selected.identifier, "hosts")}>
              {`${selected.hosts.length} ${selected.hosts.length === 1 ? "host" : "hosts"} of ${selected.max_install_count} allowed`}
            </a>
          </KeyValueItem>
          <KeyValueItem label="Agents">
            <a href={href(selected.identifier, "agents")}>
              {`${selected.agents?.length ?? 0} ${selected.agents?.length === 1 ? "agent" : "agents"}`}
            </a>
          </KeyValueItem>
          <KeyValueItem label="Created">
            {stamp(selected.created_at)}
          </KeyValueItem>
        </KeyValueList>
      </Card>
    </>
  );
  // A sandbox holds at most one agent of each type.
  const full = agentTypes.length > 0 && agentTypes.every((kind) => selected?.agents?.some((agent) => agent.type === kind.type));
  const agentsPage = selected && (
    <>
      {full && (
        <Callout
          trackingId="sandboxes.agents.full"
          title={`Add agent is unavailable: this sandbox already has an agent of every available type (${agentTypes.map((kind) => kind.label).join(", ")}).`}
        />
      )}
      <DataTable
        trackingId="sandboxes.agents.table"
        title="Agents"
        data={selected.agents ?? []}
        columns={agentRowColumns}
        searchable={false}
        emptyMessage="No agents in this sandbox."
        itemLabel={{ one: "agent", other: "agents" }}
        headerActions={
          <Button
            trackingId="sandboxes.agents.add"
            disabled={full || !agentTypes.length}
            onClick={() => go("/agents/new/?sandbox=" + encodeURIComponent(selected.identifier))}
          >
            Add agent
          </Button>
        }
      />
    </>
  );
  const waiting = selected?.hosts.filter((host) => host.state === "configured") ?? [];
  const selectedHost = selected?.hosts.find(
    (host) => "host:" + host.name === expanded,
  );
  const hostsPage = selected ? (
    <>
      {selected.hosts
        .filter((host) => host.state === "failed" && host.reason)
        .map((host) => (
          <Callout
            key={host.name}
            trackingId="sandboxes.host.failure"
            tone="danger"
            title={`${host.display_name || host.name}: ${host.reason}`}
          />
        ))}
      {selected.hosts
        .filter((host) => host.warning)
        .map((host) => (
          <Callout
            key={host.name}
            trackingId="sandboxes.host.warning"
            tone="warning"
            title={`${host.display_name || host.name}: ${host.warning}`}
            role="status"
          />
        ))}
      <DataTable
        trackingId="sandboxes.hosts.table"
        title="Hosts"
        data={selected.hosts}
        columns={hostCols}
        searchPlaceholder="Search hosts…"
        emptyMessage="Not installed on any host yet."
        headerActions={
          <Button
            trackingId="sandboxes.hosts.install"
            onClick={() => void openPicker()}
          >
            Install on the host
          </Button>
        }
      />
      {operations
        .filter(
          (operation) =>
            expanded === operation.id || expanded === "host:" + operation.host,
        )
        .map((operation) => (
          <section
            key={operation.id}
            data-operation-id={operation.id}
            aria-label={operation.host + " operation details"}
          >
            <PageHeader
              trackingId="sandboxes.host.detail"
              title={operation.host}
              description={operation.reason || operation.status}
            />
            <Button
              trackingId="sandboxes.operation.log"
              variant="ghost"
              onClick={() => setExpanded(operation.id)}
            >
              {operation.id + " · " + operation.type + " · " + operation.status}
            </Button>
            <Terminal
              trackingId="sandboxes.terminal.operation-log"
              chrome
              title={operation.type + " operation log"}
              lines={(operation.lines || ["Waiting for log output."]).map(
                (text) => ({
                  text,
                  ok: operation.status === "succeeded",
                  err: operation.status === "failed",
                }),
              )}
            />
            {operation.reason && (
              <Callout
                trackingId="sandboxes.operation.error"
                tone="danger"
                title={operation.reason}
                role="alert"
              />
            )}
          </section>
        ))}
      {selectedHost &&
        !operations.some(
          (operation) => operation.host === selectedHost.name,
        ) && (
          <section aria-label="Host details">
            <PageHeader
              trackingId="sandboxes.host.detail"
              title={selectedHost?.display_name || selectedHost?.name || "Host"}
              description={selectedHost?.reason || selectedHost?.state || ""}
            />
          </section>
        )}
    </>
  ) : null;
  const settingsPage = selected && (
    <>
      <ActionList trackingId="sandboxes.settings.actions" title="Actions">
        <ActionRow
          title="Name"
          description={
            "Currently " +
            selected.name +
            ". Renaming changes nothing on any host; the identifier stays."
          }
          action={
            <Button
              trackingId="sandboxes.settings.edit"
              onClick={() => openEditor("rename")}
            >
              Rename
            </Button>
          }
        />
        <ActionRow
          title="Max install count"
          description={
            "The most hosts this sandbox may be installed on. Currently " +
            selected.max_install_count +
            "; installed on " +
            selected.hosts.length +
            "."
          }
          action={
            <Button
              trackingId="sandboxes.settings.count"
              onClick={() => openEditor("count")}
            >
              Change max install count
            </Button>
          }
        />
        <ActionRow
          title="SSH keys"
          description={
            "Fingerprint " +
            selected.key_fingerprint +
            ". Hosts need a sync after replacement."
          }
          action={
            <Button
              trackingId="sandboxes.settings.keys"
              disabled={busy}
              onClick={() => setConfirmKeys(true)}
            >
              Replace keys
            </Button>
          }
        />
      </ActionList>
      <ActionList
        trackingId="sandboxes.settings.danger"
        title="Danger zone"
        tone="danger"
      >
        <ActionRow
          title="Delete sandbox"
          description="Uninstalls the sandbox from every host it is on, then removes it from Clawrium."
          action={
            <Button
              trackingId="sandboxes.button.delete"
              variant="destructive"
              onClick={() =>
                setRemove({
                  kind: "delete",
                  identifier: selected.identifier,
                  name: selected.name,
                  hosts: selected.hosts.map((host) => host.name).sort(),
                  agents: (selected.agents ?? []).map((agent) => agent.name),
                })
              }
            >
              Delete sandbox
            </Button>
          }
        />
      </ActionList>
    </>
  );
  const listPage = (
    <>
      <PageHeader
        trackingId="sandboxes.list.header"
        eyebrow="Fleet"
        title="Sandboxes"
        description="A sandbox is a Linux user space. Create it once, then install it on any number of hosts."
        actions={
          <Button
            trackingId="sandboxes.list.create"
            onClick={() => go("/sandboxes/new/")}
          >
            Create sandbox
          </Button>
        }
      />
      {loading ? (
        <p>Loading sandboxes…</p>
      ) : (
        <>
          <DataTable
            trackingId="sandboxes.list.table"
            searchPlaceholder="Search by name or identifier…"
            data={items}
            columns={cols}
            onRowClick={(x) => go(href(x.identifier))}
            emptyMessage="No sandboxes yet."
            itemLabel={{ one: "sandbox", other: "sandboxes" }}
          />
        </>
      )}
    </>
  );
  return (
    <PreviewShell
      className={styles.shell}
      title="Sandboxes"
      subtitle="Configuration"
      active="/sandboxes"
    >
      {loadError && (
        <Callout
          trackingId="sandboxes.list.error"
          tone="danger"
          title={loadError}
          role="alert"
          action={
            <Button
              trackingId="sandboxes.list.retry"
              size="sm"
              onClick={() => setReload((x) => x + 1)}
            >
              Retry
            </Button>
          }
        />
      )}
      {route.create ? (
        createPage
      ) : route.id && selected ? (
        <>
          <BackLink trackingId="sandboxes.link.all" href="/sandboxes/">All sandboxes</BackLink>
          {header}
          <TabNav trackingId="sandboxes.tab-nav.sections">
            <TabNavItem
              href={href(selected.identifier)}
              active={route.tab === "overview"}
              trackingId="sandboxes.tab.overview"
            >
              Overview
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "agents")}
              active={route.tab === "agents"}
              trackingId="sandboxes.tab.agents"
            >
              Agents ({selected.agents?.length ?? 0})
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "hosts")}
              active={route.tab === "hosts"}
              trackingId="sandboxes.tab.hosts"
            >
              Hosts ({selected.hosts.length})
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "settings")}
              active={route.tab === "settings"}
              trackingId="sandboxes.tab.settings"
            >
              Settings
            </TabNavItem>
          </TabNav>
          {messages}
          {waiting.length > 0 && route.tab !== "hosts" && (
            <Callout
              trackingId="sandboxes.callout.needs-sync"
              tone="warning"
              title="Hosts need a sync"
              role="status"
              action={<a className="ds-link" href={href(selected.identifier, "hosts")}>Open the Hosts tab</a>}
            >
              {waiting.map((host) => (
                <div key={host.name} className="break-words">
                  {host.display_name || host.name}: <code>{`clawctl sandbox sync ${selected.identifier} --host ${host.name}`}</code>
                </div>
              ))}
            </Callout>
          )}
          {route.tab === "overview"
            ? overview
            : route.tab === "agents"
              ? agentsPage
            : route.tab === "hosts"
              ? hostsPage
              : settingsPage}
          {pickerDialog}
        </>
      ) : route.id ? (
        loading && <p>Loading sandbox…</p>
      ) : (
        listPage
      )}
      {remove && (selected || remove.kind === "delete") && (
        <ConfirmDialog
          open
          onOpenChange={(x) => {
            if (!x) setRemove(null);
          }}
          trackingId="sandboxes.confirm-dialog.remove"
          tone="destructive"
          pending={busy}
          error={removeError}
          title={
            remove.kind === "delete"
              ? "Delete " + remove.name + "?"
              : "Uninstall " +
                (selected?.name || "sandbox") +
                " from " +
                (remove.host.display_name || remove.host.name) +
                "?"
          }
          description={
            remove.kind === "delete"
              ? (remove.hosts.length
                  ? "Remove this sandbox from: " + remove.hosts.join(", ") + "."
                  : "This sandbox has no hosts.") +
                (remove.agents.length
                  ? " Its agents are deleted with it: " + remove.agents.join(", ") + ". Providers are not affected."
                  : "")
              : "Remove the " +
                (selected?.user || "sandbox") +
                " account and its files from " +
                (remove.host.display_name || remove.host.name) +
                "."
          }
          confirmLabel={
            remove.kind === "delete" ? "Delete sandbox" : "Uninstall"
          }
          onConfirm={() => void confirm()}
        />
      )}
      {agentRemoval && (
        <DeleteAgent
          url={"/api/agents/" + encodeURIComponent(agentRemoval.identifier)}
          shown={agentRemoval}
          onClose={() => setAgentRemoval(null)}
          onDeleted={(name) => {
            setAgentRemoval(null);
            setNotice(`Deleted agent ${name}.`);
            setReload((count) => count + 1);
          }}
        />
      )}
      {editor && selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setEditor(null);
          }}
        >
          <DialogContent trackingId="sandboxes.settings.editor-dialog">
            <DialogHeader>
              <DialogTitle>
                {editor === "rename"
                  ? "Rename sandbox"
                  : editor === "count"
                    ? "Change max install count"
                    : "Edit description and labels"}
              </DialogTitle>
              <DialogDescription>
                {editor === "rename"
                  ? "The identifier stays the same and no host needs a sync."
                  : editor === "count"
                    ? "Enter a whole number of 1 or more."
                    : "Update the operator-facing description and labels."}
              </DialogDescription>
            </DialogHeader>
            {editor === "metadata" ? (
              <>
                <Field
                  trackingId="sandboxes.editor.description"
                  label="Description"
                  htmlFor="sandbox-editor-description"
                >
                  <Textarea
                    id="sandbox-editor-description"
                    trackingId="sandboxes.textarea.description"
                    value={metadata.description}
                    onChange={(event) =>
                      setMetadata({
                        ...metadata,
                        description: event.target.value,
                      })
                    }
                  />
                </Field>
                <Field
                  trackingId="sandboxes.editor.labels"
                  label="Labels (JSON object)"
                  htmlFor="sandbox-editor-labels"
                >
                  <Input
                    id="sandbox-editor-labels"
                    trackingId="sandboxes.input.labels"
                    value={metadata.labels}
                    onChange={(event) =>
                      setMetadata({ ...metadata, labels: event.target.value })
                    }
                  />
                </Field>
              </>
            ) : (
              <Field
                trackingId="sandboxes.editor.value"
                label={
                  editor === "rename"
                    ? "Name"
                    : "Max install count (whole number, 1 or more)"
                }
                htmlFor="sandbox-editor-value"
              >
                <Input
                  id="sandbox-editor-value"
                  trackingId="sandboxes.input.setting"
                  type={editor === "count" ? "number" : "text"}
                  min={editor === "count" ? "1" : undefined}
                  value={editorValue}
                  onChange={(event) => setEditorValue(event.target.value)}
                  required
                />
              </Field>
            )}
            {editorError && (
              <Callout
                trackingId="sandboxes.editor.error"
                tone="danger"
                title={editorError}
                role="alert"
              />
            )}
            <DialogFooter>
              <Button
                trackingId="sandboxes.editor.cancel"
                variant="outline"
                disabled={busy}
                onClick={() => setEditor(null)}
              >
                Cancel
              </Button>
              <Button
                trackingId="sandboxes.editor.save"
                disabled={busy}
                onClick={() => void saveEditor()}
              >
                Save
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {confirmKeys && selected && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirmKeys(false);
          }}
          trackingId="sandboxes.confirm-dialog.keys"
          title={"Replace the SSH keys of " + selected.name + "?"}
          description="Each host it is installed on needs a sync to get the new key."
          confirmLabel="Replace keys"
          pending={busy}
          error={error}
          onConfirm={() => {
            void keys();
          }}
        />
      )}
    </PreviewShell>
  );
}
