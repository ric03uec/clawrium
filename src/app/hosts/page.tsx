"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";

type Operation = { id: string; type: string; status: string; started_at: string; duration_ms: number; lines?: string[] };
type HostSummary = { id: string; platform: string };

function sameHosts(left: HostSummary[], right: HostSummary[]) {
  return left.length === right.length && left.every((host, index) => host.id === right[index].id && host.platform === right[index].platform);
}

export default function HostsPage() {
  const [host, setHost] = useState(""); const [logs, setLogs] = useState<Operation[]>([]); const [hosts, setHosts] = useState<HostSummary[]>([]); const [notice, setNotice] = useState("");
  const selectedHost = useRef(host);
  const refreshHosts = useCallback(async (signal?: AbortSignal) => {
    const r = await fetch("/api/hosts", { credentials: "same-origin", cache: "no-store", signal });
    if (!r.ok || signal?.aborted) return;
    const body = await r.json();
    if (!signal?.aborted) setHosts((current) => sameHosts(current, body.hosts) ? current : body.hosts);
  }, []);
  const refresh = useCallback(async (name: string, signal?: AbortSignal) => {
    if (!name) return;
    const r = await fetch(`/api/hosts/${encodeURIComponent(name)}/logs`, { credentials: "same-origin", cache: "no-store", signal });
    if (signal?.aborted || selectedHost.current !== name) return;
    if (!r.ok) { setNotice("Host is not enrolled."); return; }
    const body = await r.json();
    if (!signal?.aborted && selectedHost.current === name) setLogs(body.operations);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let polling = false;
    const poll = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      try { await Promise.all([refreshHosts(controller.signal), refresh(host, controller.signal)]); }
      catch { /* A transient polling failure is retried by the bounded interval. */ }
      finally { polling = false; }
    };
    void poll();
    const id = window.setInterval(() => { void poll(); }, 1000);
    return () => { controller.abort(); window.clearInterval(id); };
  }, [host, refresh, refreshHosts]);
  async function enroll(e: FormEvent) { e.preventDefault(); const r = await fetch("/api/hosts/enroll", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: host, platform: "ubuntu/x86_64" }) }); setNotice(r.ok ? "Host enrolled." : "Enrollment failed."); if (r.ok) { await Promise.all([refresh(host), refreshHosts()]); } }
  async function initialize() { const name = host; const r = await fetch(`/api/hosts/${encodeURIComponent(name)}/operations`, { method: "POST", credentials: "same-origin" }); setNotice(r.ok ? "Initialize operation started; following host logs." : "Initialize failed to start."); if (r.ok) await refresh(name); }
  return (
    <PlaceholderPage title="Hosts" route="/hosts">
      <PageHeader
        trackingId="hosts.page-header.root"
        eyebrow="Operations"
        title="Hosts"
        description="Explicitly enrolled Ubuntu x86_64 test hosts only."
      />
      <Card trackingId="hosts.card.operations">
        <form onSubmit={enroll}><label htmlFor="host-name">Test host name</label><Input id="host-name" trackingId="hosts.input.name" value={host} onChange={(e) => { selectedHost.current = e.target.value; setHost(e.target.value); setLogs([]); }} required /><Button trackingId="hosts.button.enroll" type="submit">Enroll test host</Button></form>
        <Button trackingId="hosts.button.initialize" type="button" onClick={initialize} disabled={!host}>Initialize</Button>
        {notice && <p role="status">{notice}</p>}
        <h2>Host logs</h2><ul aria-live="polite">{logs.map((o) => <li key={o.id} data-operation-id={o.id}><code>{o.id}</code> <strong>{o.type} {o.status}</strong> <time>{o.started_at || "waiting"}</time> {o.duration_ms}ms<ul>{(o.lines ?? []).map((line, index) => <li key={index}>{line}</li>)}</ul></li>)}</ul>
        <h2>Enrolled hosts</h2><ul>{hosts.map((entry) => <li key={entry.id}>{entry.id} {entry.platform}</li>)}</ul>
      </Card>
    </PlaceholderPage>
  );
}
