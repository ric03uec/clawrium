"use client";
// The fleet at a glance: four totals and the latest recorded activity, both as
// the server reports them.

import { printable } from "@/lib/printable";
import { useEffect, useState, type ReactNode } from "react";
import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import styles from "@/app/_components/narrow-shell.module.css";
import { PreviewShell } from "@/app/_components/preview-shell";
import { formatTime } from "@/app/_components/time";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";
import { Icon } from "@/design-system/icon";
import { PageHeader } from "@/design-system/page-header";
import { StatBlock } from "@/design-system/stat-block";
import { StatusChip } from "@/design-system/status-chip";

type Activity = {
  id: string;
  kind: "host" | "sandbox" | "provider";
  action: string;
  status: string;
  subject: string;
  reference: string;
  host?: string;
  host_name?: string;
  reason?: string;
  at: string;
};
type Summary = {
  agents: { total: number; installed: number };
  hosts: { total: number; attention: number };
  providers: { total: number; valid: number };
  sandboxes: { total: number; installed: number };
  activity: Activity[] | null;
};

const actions: Record<string, string> = {
  initialize: "Initialize host",
  reinitialize: "Reinitialize",
  "rotate-key": "Rotate key",
  delete: "Delete host",
  check: "Check status",
  validate: "Validate host",
  rename: "Edit name",
  "edit-labels": "Edit labels",
  "change-address": "Edit address",
  update: "Update host",
  install: "Install sandbox",
  sync: "Sync sandbox",
  uninstall: "Uninstall sandbox",
  terminal: "Terminal session",
  test: "Test connection",
};
const chips: Record<string, string> = { succeeded: "online", failed: "error", warning: "degraded", interrupted: "degraded" };

const addresses = (item: Activity) => {
  const reference = encodeURIComponent(item.reference);
  if (item.kind === "provider") return { object: `/providers/${reference}/`, detail: `/providers/${reference}/`, view: "View provider" };
  if (item.kind === "host") return { object: `/hosts/${reference}/overview/`, detail: `/hosts/${reference}/logs/?operation=${encodeURIComponent(item.id)}`, view: "View log" };
  return {
    object: `/sandboxes/${reference}/overview/`,
    detail: `/sandboxes/${reference}/hosts/?host=${encodeURIComponent(item.host ?? "")}&view=details`,
    view: "View log",
  };
};

const go = (to: string) => location.assign(to);

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let timer: number;
    let left = false;
    async function read() {
      try {
        const response = await fetch("/api/dashboard", { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = (await response.json()) as Summary;
        if (!left) {
          setSummary(body);
          setError("");
        }
      } catch {
        if (!left) setError("Unable to load the dashboard.");
      }
      if (!left) timer = window.setTimeout(read, 5000);
    }
    void read();
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, []);

  const name = (icon: ReactNode, text: string) => (
    <span className="flex items-center gap-2 text-sm font-normal text-muted-foreground">
      {icon}
      {text}
    </span>
  );
  const value = (number?: number) => number ?? "–";
  const activity = summary?.activity ?? [];

  return (
    <PreviewShell className={styles.shell} title="Dashboard" active="/dashboard">
      <PageHeader trackingId="dashboard.page-header.root" eyebrow="Overview" title="Fleet dashboard" description="Agents, hosts and providers across your fleet." />
      {error && <Callout trackingId="dashboard.callout.error" tone="danger" title={error} role="alert" />}
      <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
        <a href="/agents/" className="grid no-underline">
          <StatBlock trackingId="dashboard.stat.agents" layout="stacked" value={value(summary?.agents.total)} source={summary && `${summary.agents.installed} of ${summary.agents.total} installed`}>
            {name(<PendingIcon name="bot" size={14} trackingId="dashboard.icon.agents" />, "Agents")}
          </StatBlock>
        </a>
        <a href="/hosts/" className="grid no-underline">
          <StatBlock trackingId="dashboard.stat.hosts" layout="stacked" value={value(summary?.hosts.total)} source={summary && (summary.hosts.attention ? <span className="text-destructive">{summary.hosts.attention} need attention</span> : "None need attention")}>
            {name(<PendingIcon name="server" size={14} trackingId="dashboard.icon.hosts" />, "Hosts")}
          </StatBlock>
        </a>
        <a href="/providers/" className="grid no-underline">
          <StatBlock trackingId="dashboard.stat.providers" layout="stacked" value={value(summary?.providers.total)} source={summary && `${summary.providers.valid} of ${summary.providers.total} valid`}>
            {name(<Icon name="sparkles" size={14} trackingId="dashboard.icon.providers" />, "Providers")}
          </StatBlock>
        </a>
        <a href="/sandboxes/" className="grid no-underline">
          <StatBlock trackingId="dashboard.stat.sandboxes" layout="stacked" value={value(summary?.sandboxes.total)} source={summary && `${summary.sandboxes.installed} of ${summary.sandboxes.total} installed`}>
            {name(<PendingIcon name="box" size={14} trackingId="dashboard.icon.sandboxes" />, "Sandboxes")}
          </StatBlock>
        </a>
      </div>
      <Card trackingId="dashboard.card.activity" className="p-4">
        <Eyebrow trackingId="dashboard.eyebrow.activity" tone="muted">
          Recent activity
        </Eyebrow>
        {!summary ? (
          <p className="pt-2 text-muted-foreground">{error ? "Unavailable." : "Loading…"}</p>
        ) : !activity.length ? (
          <div className="grid justify-items-center gap-3 py-8 text-center">
            <p>Nothing has happened yet. Add a provider, then create an agent.</p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button trackingId="dashboard.empty.add-provider" variant="primary" icon={<Icon name="plus" size={16} trackingId="dashboard.icon.add-provider" />} onClick={() => go("/providers/new/")}>
                Add provider
              </Button>
              <Button trackingId="dashboard.empty.create-agent" variant="outline" onClick={() => go("/agents/new/")}>
                Create agent
              </Button>
            </div>
          </div>
        ) : (
          <ul className="divide-y divide-border pt-1 text-sm">
            {activity.map((item) => {
              const to = addresses(item);
              const failed = item.status === "failed";
              return (
                <li key={item.kind + item.id} data-status={item.status} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                  <span className="w-28 shrink-0">
                    <StatusChip trackingId="dashboard.status.activity" status={chips[item.status] ?? "checking"} label={item.status} />
                  </span>
                  <span className="min-w-0 flex-1 basis-56 break-words">
                    {actions[item.action] ?? item.action}{" "}
                    <a className="ds-link" href={to.object}>{printable(item.subject)}</a>
                    {item.host_name && (
                      <>
                        {" "}on <a className="ds-link" href={`/hosts/${encodeURIComponent(item.host_name)}/overview/`}>{item.host_name}</a>
                      </>
                    )}
                    {item.reason && <span className={`block text-sm ${failed ? "text-destructive" : "text-muted-foreground"}`}>{item.reason}</span>}
                  </span>
                  <span className="text-sm text-muted-foreground">{formatTime(item.at, "")}</span>
                  <a className="ds-link text-sm" href={to.detail}>{to.view}</a>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </PreviewShell>
  );
}
