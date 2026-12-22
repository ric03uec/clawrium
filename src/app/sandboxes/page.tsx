"use client";
import { FormEvent, useEffect, useState } from "react";
import { PreviewShell } from "@/app/_components/preview-shell";
import { PageHeader } from "@/design-system/page-header";
import { Card } from "@/design-system/card";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Textarea } from "@/design-system/textarea";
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
    [busy, setBusy] = useState(false),
    [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const select = (s: Sandbox) => {
    setSelected(s);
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
      setItems((await r.json()).sandboxes || []);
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
  async function install() {
    if (!selected || !installHost.trim()) return;
    setBusy(true); setNotice("");
    try {
      const r = await fetch(`/api/sandboxes/${encodeURIComponent(selected.identifier)}/install`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ host: installHost.trim() }) });
      if (!r.ok) throw Error(await message(r));
      const body = await r.json();
      setNotice(`Install operation ${body.operation.id} started.`);
      await refresh();
    } catch (x) { setNotice(x instanceof Error ? x.message : "Unable to install sandbox."); } finally { setBusy(false); }
  }
  return (
    <PreviewShell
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
        <Card trackingId="sandboxes.card.detail">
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
          <Field trackingId="sandboxes.field.install-host" label="Ready host" htmlFor="sandbox-install-host">
            <Input id="sandbox-install-host" trackingId="sandboxes.install.host" value={installHost} onChange={(e) => setInstallHost(e.target.value)} placeholder="host name" />
          </Field>
          <Button trackingId="sandboxes.install.button" type="button" disabled={busy || !installHost.trim()} onClick={() => void install()}>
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
        </Card>
      )}
    </PreviewShell>
  );
}
