"use client";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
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
};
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
  | { kind: "delete"; identifier: string; name: string; hosts: string[] };
const blank: Form = { name: "", description: "", maximum: "", labels: "" };
function routeFromLocation() {
  if (typeof window === "undefined")
    return { id: "", tab: "overview", create: false };
  const parts = window.location.pathname.split("/").filter(Boolean);
  const index = parts.indexOf("sandboxes");
  const identifier =
    index < 0 ? "" : decodeURIComponent(parts[index + 1] || "");
  const tab = ["overview", "hosts", "settings"].includes(parts[index + 2])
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
  const [items, setItems] = useState<Sandbox[]>([]),
    [selected, setSelected] = useState<Sandbox | null>(null),
    [route, setRoute] = useState(routeFromLocation),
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
  const parse = useCallback(() => setRoute(routeFromLocation()), []);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const r = await fetch("/api/sandboxes", {
          credentials: "same-origin",
          cache: "no-store",
          signal,
        });
        if (!r.ok) throw Error();
        const xs = (await r.json()).sandboxes || [];
        if (signal?.aborted) return;
        setItems(xs);
        if (route.id) {
          const match =
            xs.find((x: Sandbox) => x.identifier === route.id) || null;
          setSelected(match);
          if (!match) setError("Sandbox not found. It may have been deleted.");
        }
      } catch {
        setError("Unable to load sandboxes. Please retry.");
      } finally {
        setLoading(false);
      }
    },
    [route.id],
  );
  useEffect(() => {
    addEventListener("popstate", parse);
    return () => removeEventListener("popstate", parse);
  }, [parse]);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => void refresh(controller.signal);
    const timer = window.setTimeout(load, 0);
    const interval = window.setInterval(load, 1000);
    void fetch("/api/settings", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((x) => x && setDefaultMax(x.default_max_install_count))
      .catch(() => {});
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearInterval(interval);
    };
  }, [refresh]);
  useEffect(() => {
    if (!route.id) return;
    const c = new AbortController(),
      get = async () => {
        try {
          const a = await fetch(
              "/api/sandboxes/" + encodeURIComponent(route.id),
              {
                credentials: "same-origin",
                cache: "no-store",
                signal: c.signal,
              },
            ),
            b = await fetch(
              "/api/sandboxes/" + encodeURIComponent(route.id) + "/logs",
              {
                credentials: "same-origin",
                cache: "no-store",
                signal: c.signal,
              },
            );
          if (c.signal.aborted) return;
          if (a.ok) setSelected((await a.json()).sandbox);
          else if (a.status === 404) {
            setSelected(null);
            setOperations([]);
            setError("Sandbox not found. It may have been deleted.");
          } else setError("Unable to load sandbox details. Please retry.");
          if (b.ok && !c.signal.aborted)
            setOperations((await b.json()).operations || []);
        } catch {
          if (!c.signal.aborted)
            setError("Unable to load sandbox details. Please retry.");
        }
      };
    void get();
    const t = setInterval(() => void get(), 1000);
    return () => {
      c.abort();
      clearInterval(t);
    };
  }, [route.id]);
  const go = (x: string) => location.assign(x);
  const submit = async (e: FormEvent, edit = false) => {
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
      const r = await fetch(
        edit
          ? "/api/sandboxes/" + encodeURIComponent(selected!.identifier)
          : "/api/sandboxes",
        {
          method: edit ? "PUT" : "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: form.name,
            description: form.description,
            labels,
            ...(n ? { max_install_count: +n } : {}),
          }),
        },
      );
      if (!r.ok) throw Error(await message(r));
      const s = (await r.json()).sandbox;
      setSelected(s);
      setNotice(edit ? "Sandbox updated." : "Sandbox created.");
      await refresh();
      if (!edit) go(href(s.identifier));
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to save sandbox.");
    } finally {
      setBusy(false);
    }
  };
  const run = useCallback(
    async (kind: "install" | "sync" | "uninstall", host: string) => {
      if (!selected) return;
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
      } catch (x) {
        setError(
          x instanceof Error ? x.message : "Unable to " + kind + " sandbox.",
        );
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
      { accessorKey: "max_install_count", header: "Max installs" },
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
          trackingId="sandboxes.notice"
          tone="success"
          title={notice}
          role="status"
        />
      )}
      {error && (
        <Callout
          trackingId="sandboxes.error"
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
    (h) => h.name && !selected?.hosts.some((x) => x.name === h.name),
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
      title="Install on host"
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
      onPick={(id) => {
        setPicker(false);
        void run("install", id);
      }}
      confirmLabel="Install"
      emptyMessage={
        atLimit
          ? "Max install count reached: " +
            selected.hosts.length +
            " of " +
            selected.max_install_count +
            "."
          : "All available hosts already have this sandbox."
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
      <PageHeader
        trackingId="sandboxes.overview.header"
        title="Overview"
        description={selected.description || "What this sandbox is for."}
        actions={
          <Button
            trackingId="sandboxes.overview.edit-description"
            size="sm"
            variant="outline"
            onClick={() => openEditor("metadata")}
          >
            Edit description
          </Button>
        }
      />
      <KeyValueList trackingId="sandboxes.details">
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
            {selected.hosts.length + " hosts"}
          </a>
        </KeyValueItem>
        <KeyValueItem label="Created">
          {stamp(selected.created_at)}
        </KeyValueItem>
      </KeyValueList>
    </>
  );
  const selectedOperation = operations.find(
    (operation) => operation.id === expanded,
  );
  const selectedHost = selected?.hosts.find(
    (host) => "host:" + host.name === expanded,
  );
  const hostsPage = selected ? (
    <>
      <DataTable
        trackingId="sandboxes.hosts.table"
        title="Hosts"
        data={selected.hosts}
        columns={hostCols}
        searchable={false}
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
      {(selectedOperation || selectedHost) && (
        <section aria-label="Host details">
          <PageHeader
            trackingId="sandboxes.host.detail"
            title={
              selectedOperation?.host ||
              selectedHost?.display_name ||
              selectedHost?.name ||
              "Host"
            }
            description={
              selectedOperation?.reason ||
              selectedHost?.reason ||
              selectedHost?.state ||
              ""
            }
          />
          {selectedOperation && (
            <>
              <Button
                trackingId="sandboxes.operation.log"
                variant="ghost"
                onClick={() => setExpanded(selectedOperation.id)}
              >
                {selectedOperation.type + " · " + selectedOperation.status}
              </Button>
              <Terminal
                trackingId="sandboxes.terminal.operation-log"
                chrome
                title={selectedOperation.type + " operation log"}
                lines={(
                  selectedOperation.lines || ["Waiting for log output."]
                ).map((text) => ({
                  text,
                  ok: selectedOperation.status === "succeeded",
                  err: selectedOperation.status === "failed",
                }))}
              />
            </>
          )}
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
              trackingId="sandboxes.delete"
              variant="destructive"
              onClick={() =>
                setRemove({
                  kind: "delete",
                  identifier: selected.identifier,
                  name: selected.name,
                  hosts: selected.hosts.map((host) => host.name).sort(),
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
          {error && (
            <Callout
              trackingId="sandboxes.list.error"
              tone="danger"
              title={error}
              role="alert"
              action={
                <Button
                  trackingId="sandboxes.list.retry"
                  size="sm"
                  onClick={() => void refresh()}
                >
                  Retry
                </Button>
              }
            />
          )}
          <DataTable
            trackingId="sandboxes.list.table"
            title="Sandboxes"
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
      {route.create ? (
        createPage
      ) : selected ? (
        <>
          {header}
          <TabNav trackingId="sandboxes.tabs">
            <TabNavItem
              href={href(selected.identifier)}
              active={route.tab === "overview"}
              trackingId="sandboxes.tab.overview"
            >
              Overview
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
          {route.tab === "overview"
            ? overview
            : route.tab === "hosts"
              ? hostsPage
              : settingsPage}
          {pickerDialog}
        </>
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
              ? remove.hosts.length
                ? "Remove this sandbox from: " + remove.hosts.join(", ") + "."
                : "This sandbox has no hosts."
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
                    trackingId="sandboxes.editor.description.input"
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
                    trackingId="sandboxes.editor.labels.input"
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
                  trackingId="sandboxes.editor.value.input"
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
            setConfirmKeys(false);
            void keys();
          }}
        />
      )}
    </PreviewShell>
  );
}
