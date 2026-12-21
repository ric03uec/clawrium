"use client";

import { FormEvent, useEffect, useState } from "react";
import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";

type Operation = { id: string; type: string; status: string; started_at: string; duration_ms: number; lines: string[] };
type HostSummary = { id: string; platform: string };
export default function HostsPage() {
  const [host, setHost] = useState(""); const [logs, setLogs] = useState<Operation[]>([]); const [hosts, setHosts] = useState<HostSummary[]>([]); const [notice, setNotice] = useState("");
  async function refreshHosts() { const r = await fetch("/api/hosts", { credentials: "same-origin", cache: "no-store" }); if (r.ok) setHosts((await r.json()).hosts); }
  async function refresh(name = host) { if (!name) return; const r = await fetch(`/api/hosts/${encodeURIComponent(name)}/logs`, { credentials: "same-origin", cache: "no-store" }); if (!r.ok) { setNotice("Host is not enrolled."); return; } const body = await r.json(); setLogs(body.operations); }
  useEffect(() => { refreshHosts(); const id = window.setInterval(() => { refresh(); refreshHosts(); }, 300); return () => window.clearInterval(id); });
  async function enroll(e: FormEvent) { e.preventDefault(); const r = await fetch("/api/hosts/enroll", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: host, platform: "ubuntu/x86_64" }) }); setNotice(r.ok ? "Host enrolled." : "Enrollment failed."); if (r.ok) refresh(); }
  async function initialize() { const r = await fetch(`/api/hosts/${encodeURIComponent(host)}/operations`, { method: "POST", credentials: "same-origin" }); setNotice(r.ok ? "Initialize operation started; following host logs." : "Initialize failed to start."); if (r.ok) refresh(); }
  return (
    <PlaceholderPage title="Hosts" route="/hosts">
      <PageHeader
        trackingId="hosts.page-header.root"
        eyebrow="Operations"
        title="Hosts"
        description="Explicitly enrolled Ubuntu x86_64 test hosts only."
      />
      <Card trackingId="hosts.card.operations">
        <form onSubmit={enroll}><label htmlFor="host-name">Test host name</label><Input id="host-name" trackingId="hosts.input.name" value={host} onChange={(e) => setHost(e.target.value)} required /><Button trackingId="hosts.button.enroll" type="submit">Enroll test host</Button></form>
        <Button trackingId="hosts.button.initialize" onClick={initialize} disabled={!host}>Initialize</Button>
        {notice && <p role="status">{notice}</p>}
        <h2>Host logs</h2><ul aria-live="polite">{logs.map((o) => <li key={o.id} data-operation-id={o.id}><code>{o.id}</code> <strong>{o.type} {o.status}</strong> <time>{o.started_at || "waiting"}</time> {o.duration_ms}ms<ul>{o.lines.map((line, index) => <li key={index}>{line}</li>)}</ul></li>)}</ul>
        <h2>Enrolled hosts</h2><ul>{hosts.map((entry) => <li key={entry.id}>{entry.id} {entry.platform}</li>)}</ul>
      </Card>
    </PlaceholderPage>
  );
}
