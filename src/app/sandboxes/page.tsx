"use client";
import { FormEvent, useEffect, useState } from "react";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { PageHeader } from "@/design-system/page-header";
import { Card } from "@/design-system/card";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Textarea } from "@/design-system/textarea";
import { StatusChip } from "@/design-system/status-chip";
import { Terminal } from "@/design-system/terminal";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
type Sandbox = {
  name: string;
  identifier: string;
  description: string;
  labels: Record<string, string>;
  max_install_count: number;
  user: string;
  key_fingerprint: string;
  key_replaced_at?: string;
  hosts: { name: string; state: string; reason?: string; installed_at?: string }[];
};
type SaveRequest = {
  name: string;
  description: string;
  labels: Record<string, string>;
  max_install_count?: number;
};
type FormModel = { name: string; description: string; labels: string; maximum: string };
type SandboxOperation = { id: string; host: string; type: string; status: string; reason?: string; started_at?: string; finished_at?: string; lines?: string[] };
type Removal = { kind: "uninstall"; sandbox: Sandbox; host: string } | { kind: "delete"; sandbox: Sandbox };
const emptyForm: FormModel = { name: "", description: "", labels: "", maximum: "" };
async function message(r: Response) {
  return (
    (await r.json().catch(() => ({ error: "Request failed." }))).error ||
    "Request failed."
  );
}
export default function SandboxesPage() {
  const [items, setItems] = useState<Sandbox[]>([]),
    [selected, setSelected] = useState<Sandbox | null>(null),
    [createForm, setCreateForm] = useState<FormModel>(emptyForm),
    [editForm, setEditForm] = useState<FormModel>(emptyForm),
    [notice, setNotice] = useState(""),
    [installHost, setInstallHost] = useState(""),
    [operations, setOperations] = useState<SandboxOperation[]>([]),
    [selectedOperation, setSelectedOperation] = useState<string | null>(null),
    [removal, setRemoval] = useState<Removal | null>(null),
    [removalError, setRemovalError] = useState(""),
    [busy, setBusy] = useState(false),
    [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const selectedIdentifier = selected?.identifier;
  const select = (s: Sandbox) => {
    setSelected(s);
    setOperations([]);
    setSelectedOperation(null);
    setEditForm({ name: s.name, description: s.description, labels: Object.keys(s.labels).length ? JSON.stringify(s.labels) : "", maximum: String(s.max_install_count) });
  };
  const refresh = async () => {
    setState("loading");
    try {
      const r = await fetch("/api/sandboxes", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok) throw Error();
      const sandboxes: Sandbox[] = (await r.json()).sandboxes || [];
      setItems(sandboxes);
      setSelected((current) => current ? sandboxes.find((sandbox) => sandbox.identifier === current.identifier) ?? null : null);
      setState("ready");
    } catch {
      setState("failed");
    }
  };
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!selectedIdentifier) return;
    const controller = new AbortController();
    const refreshOperations = async () => {
      try {
        const [logsResponse, listResponse] = await Promise.all([
          fetch(`/api/sandboxes/${encodeURIComponent(selectedIdentifier)}/logs`, { credentials: "same-origin", cache: "no-store", signal: controller.signal }),
          fetch("/api/sandboxes", { credentials: "same-origin", cache: "no-store", signal: controller.signal }),
        ]);
        if (controller.signal.aborted) return;
        if (logsResponse.ok) setOperations((await logsResponse.json()).operations || []);
        if (listResponse.ok) {
          const sandboxes: Sandbox[] = (await listResponse.json()).sandboxes || [];
          setItems(sandboxes);
          setSelected((current) => current?.identifier === selectedIdentifier ? sandboxes.find((sandbox) => sandbox.identifier === selectedIdentifier) ?? null : current);
        }
      } catch { /* next poll recovers a restarted kernel */ }
    };
    void refreshOperations();
    const interval = window.setInterval(() => { void refreshOperations(); }, 1000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [selectedIdentifier]);
  const fields = (edit: boolean, form: FormModel, setForm: (form: FormModel) => void) => {
    const prefix = edit ? "sandbox-edit" : "sandbox";
    return (
      <>
        <Field
          trackingId="sandboxes.field.name"
          label="Name"
          htmlFor={`${prefix}-name`}
        >
          <Input
            id={`${prefix}-name`}
            trackingId="sandboxes.name.input"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            required
          />
        </Field>
        <Field
          trackingId="sandboxes.field.description"
          label="Description"
          htmlFor={`${prefix}-description`}
        >
          <Textarea
            id={`${prefix}-description`}
            trackingId="sandboxes.description.input"
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
        </Field>
        <Field
          trackingId="sandboxes.field.labels"
          label="Labels (JSON object)"
          htmlFor={`${prefix}-labels`}
        >
          <Input
            id={`${prefix}-labels`}
            trackingId="sandboxes.labels.input"
            value={form.labels}
            onChange={(e) => setForm({ ...form, labels: e.target.value })}
            placeholder={'{"team":"platform"}'}
          />
        </Field>
        <Field
          trackingId="sandboxes.field.maximum"
          label="Max install count"
          htmlFor={`${prefix}-maximum`}
        >
          <Input
            id={`${prefix}-maximum`}
            trackingId="sandboxes.maximum.input"
            type="number"
            min="1"
            value={form.maximum}
            onChange={(e) => setForm({ ...form, maximum: e.target.value })}
            required={edit}
          />
        </Field>
      </>
    );
  };
  async function save(e: FormEvent, edit: boolean, form: FormModel) {
    e.preventDefault();
    setBusy(true);
    setNotice("");
    try {
      const payload: SaveRequest = {
        name: form.name,
        description: form.description,
        labels: form.labels ? (JSON.parse(form.labels) as Record<string, string>) : {},
      };
      if (form.maximum) payload.max_install_count = Number(form.maximum);
      const url = edit
        ? `/api/sandboxes/${encodeURIComponent(selected!.identifier)}`
        : "/api/sandboxes";
      const r = await fetch(url, {
        method: edit ? "PUT" : "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!r.ok) throw Error(await message(r));
      select((await r.json()).sandbox);
      if (!edit) setCreateForm(emptyForm);
      setNotice(edit ? "Sandbox updated." : "Sandbox created.");
      await refresh();
    } catch (x) {
      setNotice(x instanceof Error ? x.message : "Unable to save sandbox.");
    } finally {
      setBusy(false);
    }
  }
  async function rotate() {
    if (!selected) return;
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch(
        `/api/sandboxes/${encodeURIComponent(selected.identifier)}`,
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: '{"replace_keys":true}',
        },
      );
      if (!r.ok) throw Error(await message(r));
      select((await r.json()).sandbox);
      setNotice("Sandbox keys replaced.");
      await refresh();
    } catch (x) {
      setNotice(x instanceof Error ? x.message : "Unable to replace keys.");
    } finally {
      setBusy(false);
    }
  }
  async function startOperation(kind: "install" | "sync" | "uninstall", host: string, sandbox = selected) {
    if (!sandbox || !host) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/sandboxes/${encodeURIComponent(sandbox.identifier)}/${kind}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host }),
      });
      if (!response.ok) throw Error(await message(response));
      const { operation } = await response.json() as { operation: SandboxOperation };
      setOperations((current) => [operation, ...current.filter((item) => item.id !== operation.id)]);
      setSelectedOperation(operation.id);
      const label = { install: "Install", sync: "Sync", uninstall: "Uninstall" }[kind];
      setNotice(`${label} operation ${operation.id} started.`);
      if (kind === "uninstall") setRemoval(null);
      await refresh();
    } catch (error) {
      const reason = error instanceof Error ? error.message : `Unable to ${kind} sandbox.`;
      if (kind === "uninstall") setRemovalError(reason);
      else setNotice(reason);
    } finally {
      setBusy(false);
    }
  }
  function reviewRemoval(request: Removal) {
    setRemovalError("");
    setRemoval(request);
  }
  async function confirmRemoval() {
    if (!removal || busy) return;
    const { sandbox } = removal;
    if (removal.kind === "uninstall") {
      await startOperation("uninstall", removal.host, sandbox);
      return;
    }
    setBusy(true);
    setRemovalError("");
    try {
      const path = `/api/sandboxes/${encodeURIComponent(sandbox.identifier)}`;
      const response = await fetch(path, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm_name: sandbox.name, hosts: sandbox.hosts.map((host) => host.name).sort() }),
      });
      if (!response.ok) {
        const reason = await message(response);
        if (response.status === 409) {
          const latest = await fetch(path, { credentials: "same-origin", cache: "no-store" });
          if (latest.ok) setRemoval({ kind: "delete", sandbox: (await latest.json()).sandbox });
        }
        throw Error(reason);
      }
      const result = await response.json() as { deleted?: boolean; name?: string };
      if (result.deleted !== true || result.name !== sandbox.name) {
        throw Error("The server did not confirm sandbox deletion.");
      }
      setSelected(null);
      setOperations([]);
      setSelectedOperation(null);
      setRemoval(null);
      setNotice(`Deleted ${result.name}.`);
      await refresh();
    } catch (error) {
      setRemovalError(error instanceof Error ? error.message : "Unable to delete sandbox.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <PreviewShell
      className={styles.shell}
      title="Sandboxes"
      subtitle="Configuration"
      active="/sandboxes"
    >
      <PageHeader
        trackingId="sandboxes.page.header"
        eyebrow="Linux user spaces"
        title="Sandboxes"
        description="Create a sandbox once, then install it on hosts later."
      />
      <Card trackingId="sandboxes.card.create">
        <form onSubmit={(e) => save(e, false, createForm)}>
          {fields(false, createForm, setCreateForm)}
          {notice && <p role="alert">{notice}</p>}
          <Button
            trackingId="sandboxes.create.button"
            type="submit"
            disabled={busy}
          >
            {busy ? "Saving…" : "Create sandbox"}
          </Button>
        </form>
      </Card>
      <Card trackingId="sandboxes.card.list">
        <h2>Sandboxes</h2>
        <p>
          {state === "loading"
            ? "Loading sandboxes…"
            : state === "failed"
              ? "Unable to load sandboxes. Please try again."
              : ""}
        </p>
        {state === "ready" && items.length === 0 ? (
          <p>No sandboxes yet.</p>
        ) : (
          <ul>
            {items.map((s) => (
              <li key={s.identifier}>
                <button type="button" onClick={() => select(s)}>
                  {s.name}
                </button>{" "}
                — {s.identifier} · {s.hosts.length} hosts · max{" "}
                {s.max_install_count}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {selected && (
        <Card trackingId="sandboxes.card.detail" className="min-w-0 [overflow-wrap:anywhere]">
          <h2>{selected.name}</h2>
          <p>{selected.description || "No description."}</p>
          <p>Identifier: {selected.identifier}</p>
          <p>User on hosts: {selected.user}</p>
          <p>Key fingerprint: {selected.key_fingerprint}</p>
          <p>Max install count: {selected.max_install_count}</p>
          <p>
            Labels:{" "}
            {Object.entries(selected.labels)
              .map(([k, v]) => `${k}=${v}`)
              .join(", ") || "none"}
          </p>
          <p>
            {selected.key_replaced_at
              ? `Key replaced at: ${selected.key_replaced_at}`
              : "Keys have not been replaced."}
          </p>
          <p>
            Hosts:{" "}
            {selected.hosts.map((h) => `${h.name} (${h.state}${h.reason ? `: ${h.reason}` : ""}${h.installed_at ? ` at ${h.installed_at}` : ""})`).join(", ") ||
              "none"}
          </p>
          <section aria-label="Sandbox host states" className="space-y-2">
            <h3>Hosts</h3>
            {selected.hosts.length ? selected.hosts.map((host) => (
              <div key={host.name} className="flex flex-wrap items-center gap-2">
                <strong>{host.name}</strong>
                <StatusChip trackingId="sandboxes.status.host" status={host.state === "installed" ? "online" : host.state === "failed" ? "error" : "checking"} label={host.state} />
                {host.installed_at && <time dateTime={host.installed_at}>Installed {host.installed_at}</time>}
                {host.reason && <span>Reason: {host.reason}</span>}
                <Button trackingId="sandboxes.sync.button" type="button" size="sm" disabled={busy || host.state === "installing"} onClick={() => void startOperation("sync", host.name)}>Sync</Button>
                <Button trackingId="sandboxes.button.uninstall" type="button" variant="destructive" size="sm" disabled={busy} onClick={() => reviewRemoval({ kind: "uninstall", sandbox: selected, host: host.name })}>
                  Uninstall
                </Button>
              </div>
            )) : <p>No hosts have this sandbox.</p>}
          </section>
          <section aria-label="Sandbox operations" className="space-y-2">
            <h3>Operation history</h3>
            {operations.length ? operations.map((operation) => (
              <div key={operation.id} data-operation-id={operation.id} className="space-y-2">
                <Button trackingId="sandboxes.button.operation-log" type="button" variant="ghost" size="sm" onClick={() => setSelectedOperation(operation.id)}>
                  {operation.type} · {operation.host} · {operation.status}
                </Button>
                {operation.reason && <p>Reason: {operation.reason}</p>}
                {selectedOperation === operation.id && <Terminal trackingId="sandboxes.terminal.operation-log" chrome title={`${operation.type} operation log`} lines={(operation.lines || ["No log lines were recorded for this operation."]).map((text) => ({ text, ok: operation.status === "succeeded", err: operation.status === "failed" }))} />}
              </div>
            )) : <p>No sandbox operations yet.</p>}
          </section>
          <Field trackingId="sandboxes.field.install-host" label="Ready host" htmlFor="sandbox-install-host">
            <Input id="sandbox-install-host" trackingId="sandboxes.install.host" value={installHost} onChange={(e) => setInstallHost(e.target.value)} placeholder="host name" />
          </Field>
          <Button trackingId="sandboxes.install.button" type="button" disabled={busy || !installHost.trim()} onClick={() => void startOperation("install", installHost.trim())}>
            {busy ? "Installing…" : "Install on host"}
          </Button>
          <form onSubmit={(e) => save(e, true, editForm)}>
            {fields(true, editForm, setEditForm)}
            <Button
              trackingId="sandboxes.edit.save"
              type="submit"
              disabled={busy}
            >
              {busy ? "Saving…" : "Save sandbox"}
            </Button>{" "}
            <Button
              trackingId="sandboxes.edit.keys"
              type="button"
              disabled={busy}
              onClick={() => void rotate()}
            >
              Replace keys
            </Button>
          </form>
          <Button trackingId="sandboxes.button.delete" type="button" variant="destructive" disabled={busy} onClick={() => reviewRemoval({ kind: "delete", sandbox: selected })}>
            Delete sandbox
          </Button>
        </Card>
      )}
      {removal && (
        <ConfirmDialog
          open
          trackingId="sandboxes.confirm-dialog.remove"
          tone="destructive"
          pending={busy}
          error={removalError}
          title={removal.kind === "delete" ? `Delete ${removal.sandbox.name}?` : `Uninstall ${removal.sandbox.name} from ${removal.host}?`}
          description={removal.kind === "uninstall"
            ? `Remove the ${removal.sandbox.user} account and its files from ${removal.host}. The sandbox stays in Clawrium.`
            : removal.sandbox.hosts.length
              ? `Remove this sandbox’s account and files from these hosts: ${removal.sandbox.hosts.map((host) => host.name).join(", ")}. Then delete the sandbox and its keys.`
              : "This sandbox has no hosts. Delete its record and keys."}
          confirmLabel={removal.kind === "delete" ? "Delete sandbox" : "Uninstall"}
          onOpenChange={(open) => { if (!open) setRemoval(null); }}
          onConfirm={() => void confirmRemoval()}
        />
      )}
    </PreviewShell>
  );
}
