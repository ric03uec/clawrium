"use client";

import { FormEvent, useEffect, useState } from "react";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
import { PreviewShell } from "@/app/_components/preview-shell";
type Health = { version: string; database: string };
export default function Settings() {
  const [health, setHealth] = useState<Health | null>(null);
  const [current, setCurrent] = useState(""); const [next, setNext] = useState("");
  const [message, setMessage] = useState(""); const [pending, setPending] = useState(false);
  useEffect(() => { fetch("/healthz").then((r) => r.ok ? r.json() : null).then(setHealth).catch(() => setHealth(null)); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPending(true); setMessage("");
    try {
      const r = await fetch("/api/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ current_password: current, new_password: next }) });
      if (!r.ok) { const body = await r.json().catch(() => null); throw new Error(body?.error || "Password change failed."); }
      setCurrent(""); setNext(""); setMessage("Password changed. Other sessions have been signed out.");
    } catch (e) { setMessage(e instanceof Error ? e.message : "Password change failed."); } finally { setPending(false); }
  }
  return (
    <PreviewShell title="Settings" subtitle="Administration" active="/settings">
      <PageHeader
        trackingId="settings.page-header.root"
        eyebrow="Server"
        title="Settings"
        description="Manage the administrator password."
      />
      <Card trackingId="settings.card.status"><p>Version: {health?.version ?? "Loading…"}</p><p>Database: {health?.database ?? "Loading…"}</p></Card>
      <Card trackingId="settings.card.password"><form onSubmit={submit} aria-describedby={message ? "password-message" : undefined}>
        <Field trackingId="settings.field.current-password" label="Current password" htmlFor="current-password"><Input id="current-password" trackingId="settings.input.current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></Field>
        <Field trackingId="settings.field.new-password" label="New password" htmlFor="new-password"><Input id="new-password" trackingId="settings.input.new-password" type="password" autoComplete="new-password" minLength={12} maxLength={72} value={next} onChange={(e) => setNext(e.target.value)} required /></Field>
        {message && <Callout trackingId="settings.callout.result" title={message.includes("changed") ? "Password changed" : "Unable to change password"}><span id="password-message" role="status">{message}</span></Callout>}
        <Button trackingId="settings.button.save" type="submit" disabled={pending}>{pending ? "Saving…" : "Change password"}</Button>
      </form></Card>
    </PreviewShell>
  );
}
