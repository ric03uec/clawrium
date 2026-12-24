"use client";

import { FormEvent, useEffect, useState } from "react";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PageHeader } from "@/design-system/page-header";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/design-system/ui/dialog";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import styles from "@/app/_components/narrow-shell.module.css";
import { PreviewShell } from "@/app/_components/preview-shell";

type Health = { status: string; version: string; database: string; ansible_version: string };
type Values = { default_max_install_count: number; operation_limit: number; gui_port: number };

export default function Settings() {
  const [health, setHealth] = useState<Health | null>(null);
  const [values, setValues] = useState<Values | null>(null);
  const [loadError, setLoadError] = useState("");
  const [editor, setEditor] = useState<"maximum" | "password" | null>(null);
  const [maximum, setMaximum] = useState("");
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);

  useEffect(() => {
    // An unhealthy server still answers with what it knows.
    fetch("/healthz", { cache: "no-store" })
      .then((response) => response.json())
      .then(setHealth)
      .catch(() => setLoadError("Server status is unavailable."));
    fetch("/api/settings", { credentials: "same-origin", cache: "no-store" })
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then(setValues)
      .catch(() => setLoadError("Unable to load settings. Reload the page to retry."));
  }, []);

  const open = (kind: "maximum" | "password") => {
    setError("");
    setNotice("");
    setCurrent("");
    setNext("");
    setMaximum(String(values?.default_max_install_count ?? ""));
    setEditor(kind);
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    setError("");
    const count = Number(maximum);
    if (editor === "maximum" && (!Number.isInteger(count) || count < 1)) {
      setError("Default max install count must be a whole number of 1 or more.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch(editor === "maximum" ? "/api/settings" : "/api/auth/password", {
        method: editor === "maximum" ? "PUT" : "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(editor === "maximum" ? { default_max_install_count: count } : { current_password: current, new_password: next }),
      });
      if (!response.ok) {
        // A password failure's text is not passed on, whatever answered.
        if (editor === "password") throw new Error(response.status === 401 ? "Current password is incorrect." : "Unable to change password. Please try again.");
        throw new Error((await response.json().catch(() => ({}))).error || "Unable to save setting.");
      }
      if (editor === "maximum" && values) setValues({ ...values, default_max_install_count: count });
      setNotice(editor === "maximum" ? "Default max install count saved." : "Password changed. Other sessions have been signed out.");
      setEditor(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save setting.");
    } finally {
      setPending(false);
    }
  }

  const loading = loadError ? "Unavailable" : "Loading…";

  return (
    <PreviewShell className={styles.shell} title="Settings" subtitle="Controller" active="/settings">
      <PageHeader
        trackingId="settings.page-header.root"
        eyebrow="Controller"
        title="Settings"
        description="The server that manages your fleet, and its defaults."
      />
      {loadError && <Callout trackingId="settings.callout.load" tone="danger" title={loadError} role="alert" />}
      {notice && <Callout trackingId="settings.callout.result" tone="success" title={notice} role="status" />}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card trackingId="settings.card.controller" className="p-4">
          <Eyebrow trackingId="settings.card.controller-title" tone="muted">
            Controller
          </Eyebrow>
          <KeyValueList trackingId="settings.key-value-list.controller">
            <KeyValueItem label="Version">{health ? <CodeText>{health.version}</CodeText> : loading}</KeyValueItem>
            <KeyValueItem label="Status">{health?.status ?? loading}</KeyValueItem>
            <KeyValueItem label="Database">{health?.database ?? loading}</KeyValueItem>
            <KeyValueItem label="Ansible">{health?.ansible_version ?? loading}</KeyValueItem>
            <KeyValueItem label="Concurrent host operations">{values?.operation_limit ?? loading}</KeyValueItem>
          </KeyValueList>
        </Card>
        <Card trackingId="settings.card.gui" className="p-4">
          <Eyebrow trackingId="settings.card.gui-title" tone="muted">
            GUI
          </Eyebrow>
          <KeyValueList trackingId="settings.key-value-list.gui">
            <KeyValueItem label="Port">{values ? values.gui_port ? <CodeText>{values.gui_port}</CodeText> : "Not set by this deployment" : loading}</KeyValueItem>
          </KeyValueList>
        </Card>
      </div>
      <ActionList trackingId="settings.actions.sandboxes" title="Sandboxes">
        <ActionRow
          title="Default max install count"
          description={
            values ? (
              <>
                Currently <CodeText>{values.default_max_install_count}</CodeText>. Used for new sandboxes that do not set their own.
              </>
            ) : (
              loading
            )
          }
          action={
            <Button trackingId="settings.button.maximum" variant="outline" aria-label="Edit default max install count" disabled={!values} onClick={() => open("maximum")}>
              Edit
            </Button>
          }
        />
      </ActionList>
      <ActionList trackingId="settings.actions.account" title="Account">
        <ActionRow
          title="Password"
          description="Changing it signs out other sessions."
          action={
            <Button trackingId="settings.button.password" variant="outline" aria-label="Edit password" onClick={() => open("password")}>
              Edit
            </Button>
          }
        />
      </ActionList>
      {editor && (
        <Dialog open onOpenChange={(shown) => !shown && !pending && setEditor(null)}>
          <DialogContent trackingId="settings.dialog.editor">
            <DialogHeader>
              <DialogTitle>{editor === "maximum" ? "Edit default max install count" : "Edit password"}</DialogTitle>
              <DialogDescription>{editor === "maximum" ? "Enter a whole number of 1 or more." : "The new password needs 12 to 72 characters."}</DialogDescription>
            </DialogHeader>
            <form className="grid gap-4" onSubmit={(event) => void save(event)}>
              {editor === "maximum" ? (
                <Field trackingId="settings.field.default-max-install-count" label="Default max install count" htmlFor="default-max-install-count">
                  <Input id="default-max-install-count" trackingId="settings.input.default-max-install-count" type="number" min="1" required value={maximum} onChange={(event) => setMaximum(event.target.value)} />
                </Field>
              ) : (
                <>
                  <Field trackingId="settings.field.current-password" label="Current password" htmlFor="current-password">
                    <Input id="current-password" trackingId="settings.input.current-password" type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} required />
                  </Field>
                  <Field trackingId="settings.field.new-password" label="New password" htmlFor="new-password">
                    <Input id="new-password" trackingId="settings.input.new-password" type="password" autoComplete="new-password" minLength={12} maxLength={72} value={next} onChange={(event) => setNext(event.target.value)} required />
                  </Field>
                </>
              )}
              {error && <Callout trackingId="settings.callout.error" tone="danger" title={error} role="alert" />}
              <DividedDialogFooter trackingId="settings.editor.footer">
                <Button trackingId="settings.editor.cancel" type="button" variant="ghost" disabled={pending} onClick={() => setEditor(null)}>
                  Cancel
                </Button>
                <Button trackingId="settings.editor.save" type="submit" variant="primary" disabled={pending}>
                  {pending ? "Saving…" : "Save"}
                </Button>
              </DividedDialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </PreviewShell>
  );
}
