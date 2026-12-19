"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Button } from "@/design-system/button";
import { PreviewShell } from "@/app/_components/preview-shell";
type Health = { version: string; database: string };
type Result = { kind: "success" | "error"; text: string } | null;
export default function Settings() {
  const [health, setHealth] = useState<Health | null>(null);
  const [healthError, setHealthError] = useState(false);
  const [current, setCurrent] = useState(""); const [next, setNext] = useState("");
  const [result, setResult] = useState<Result>(null); const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  useEffect(() => { fetch("/healthz").then((r) => { if (!r.ok) throw new Error(); return r.json(); }).then(setHealth).catch(() => setHealthError(true)); }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (submitting.current) return; submitting.current = true; setPending(true); setResult(null);
    try {
      const r = await fetch("/api/auth/password", { method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ current_password: current, new_password: next }) });
      if (!r.ok) {
        // API error details are for machine clients.  Keep browser feedback
        // stable and safe even when an intermediary returns arbitrary text.
        throw new Error(r.status === 401 ? "Current password is incorrect." : "Unable to change password. Please try again.");
      }
      setCurrent(""); setNext(""); setResult({ kind: "success", text: "Password changed. Other sessions have been signed out." });
    } catch (e) { setResult({ kind: "error", text: e instanceof Error ? e.message : "Password change failed." }); } finally { setPending(false); submitting.current = false; }
  }
  return (
    <PreviewShell title="Settings" subtitle="Administration" active="/settings">
      <PageHeader
        trackingId="settings.page-header.root"
        eyebrow="Server"
        title="Settings"
        description="Manage the administrator password."
      />
      <Card trackingId="settings.card.status">{healthError ? <p role="alert">Server status is unavailable.</p> : <><p>Version: {health?.version ?? "Loading…"}</p><p>Database: {health?.database ?? "Loading…"}</p></>}</Card>
      <Card trackingId="settings.card.password"><form onSubmit={submit} aria-describedby={result ? "password-message" : undefined}>
        <Field trackingId="settings.field.current-password" label="Current password" htmlFor="current-password"><Input id="current-password" trackingId="settings.input.current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></Field>
        <Field trackingId="settings.field.new-password" label="New password" htmlFor="new-password"><Input id="new-password" trackingId="settings.input.new-password" type="password" autoComplete="new-password" minLength={12} maxLength={72} value={next} onChange={(e) => setNext(e.target.value)} required /></Field>
        {result && <Callout trackingId="settings.callout.result" title={result.kind === "success" ? "Password changed" : "Unable to change password"}><span id="password-message" role={result.kind === "error" ? "alert" : "status"}>{result.text}</span></Callout>}
        <Button trackingId="settings.button.save" type="submit" disabled={pending}>{pending ? "Saving…" : "Change password"}</Button>
      </form></Card>
    </PreviewShell>
  );
}
