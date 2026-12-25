"use client";
// The fleet at a glance: a card for each of sandboxes, hosts and providers, and
// the recorded activity, all as the server reports them and read again every
// five seconds.

import { printable } from "@/lib/printable";
import { useEffect, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import styles from "@/app/_components/narrow-shell.module.css";
import { PreviewShell } from "@/app/_components/preview-shell";
import { formatTime } from "@/app/_components/time";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { DataTable } from "@/design-system/data-table";
import { MetricCard } from "@/design-system/metric-card";
import { MetricCardGrid } from "@/design-system/metric-card-grid";
import { StatusChip } from "@/design-system/status-chip";

type Entry = {
  id: number;
  at: string;
  type: "agent" | "sandbox" | "host" | "provider";
  reference: string;
  name: string;
  summary: string;
  host?: string;
  result: "running" | "succeeded" | "failed" | "interrupted" | "warning";
  reason?: string;
  operation_id?: string;
  exists: boolean;
  log: boolean;
};
type Summary = {
  agents: { total: number };
  hosts: { total: number; attention: number };
  providers: { total: number; used: number };
  sandboxes: { total: number; installed: number };
};
type Activity = { entries: Entry[]; total: number; read: string };

const types = { agent: "Agent", sandbox: "Sandbox", host: "Host", provider: "Provider" };
const results = {
  running: { label: "Running", status: "checking" },
  succeeded: { label: "Succeeded", status: "online" },
  failed: { label: "Failed", status: "error" },
  interrupted: { label: "Interrupted", status: "degraded" },
  warning: { label: "Warning", status: "degraded" },
};

const objectPage = (entry: Entry) => {
  const reference = encodeURIComponent(entry.reference);
  if (entry.type === "host") return `/hosts/${reference}/overview/`;
  if (entry.type === "sandbox") return `/sandboxes/${reference}/overview/`;
  return `/${entry.type}s/${reference}/`;
};
// Only host and sandbox operations have a log.
const logPage = (entry: Entry) =>
  entry.type === "host"
    ? `/hosts/${encodeURIComponent(entry.reference)}/logs/?operation=${encodeURIComponent(entry.operation_id ?? "")}`
    : `/sandboxes/${encodeURIComponent(entry.reference)}/hosts/?host=${encodeURIComponent(entry.host ?? "")}&view=details`;

// Each column's value is the text it shows, so that the search finds it.
const columns: ColumnDef<Entry>[] = [
  {
    id: "time",
    header: "Time",
    accessorFn: (entry) => formatTime(entry.at, "").replace(/\s/g, " "),
    sortingFn: (a, b) => Date.parse(a.original.at) - Date.parse(b.original.at) || a.original.id - b.original.id,
    cell: ({ row }) => formatTime(row.original.at, ""),
  },
  { id: "type", header: "Type", accessorFn: (entry) => types[entry.type] },
  {
    id: "name",
    header: "Name",
    accessorFn: (entry) => printable(entry.name),
    cell: ({ row }) =>
      row.original.exists ? (
        <a className="ds-link" href={objectPage(row.original)}>{printable(row.original.name)}</a>
      ) : (
        printable(row.original.name)
      ),
  },
  {
    id: "what",
    header: "What happened",
    accessorFn: (entry) => printable(entry.summary),
    cell: ({ row }) =>
      row.original.log ? (
        <a className="ds-link" href={logPage(row.original)}>{printable(row.original.summary)}</a>
      ) : (
        printable(row.original.summary)
      ),
  },
  {
    id: "result",
    header: "Result",
    accessorFn: (entry) => `${results[entry.result].label} ${printable(entry.reason ?? "")}`,
    cell: ({ row }) => {
      const { result, reason } = row.original;
      return (
        <>
          <StatusChip trackingId="dashboard.status.activity" status={results[result].status} label={results[result].label} />
          {reason && (
            <span className={`block max-w-sm min-w-48 whitespace-normal break-words ${result === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
              {printable(reason)}
            </span>
          )}
        </>
      );
    },
  },
];

const needAttention = (count: number) => (count ? `${count} ${count === 1 ? "needs" : "need"} attention` : "All ready");
const go = (to: string) => location.assign(to);

async function read<Body>(path: string) {
  const response = await fetch(path, { credentials: "same-origin", cache: "no-store" });
  if (!response.ok) throw new Error();
  return (await response.json()) as Body;
}

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let timer: number;
    let left = false;
    async function refresh() {
      try {
        const [totals, page] = await Promise.all([
          read<Summary>("/api/dashboard"),
          read<{ activity: Entry[]; total: number }>("/api/activity?size=50"),
        ]);
        if (!left) {
          const next = JSON.stringify(page.activity);
          setSummary(totals);
          // The table goes back to its first page when it is handed a new list,
          // so the same entries are kept as the same list.
          setActivity((last) => (last?.read === next ? last : { entries: page.activity, total: page.total, read: next }));
          setError("");
        }
      } catch {
        if (!left) setError("Unable to load the dashboard.");
      }
      if (!left) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      left = true;
      window.clearTimeout(timer);
    };
  }, []);

  const nothing =
    summary && activity && !activity.total && ![summary.sandboxes, summary.hosts, summary.providers, summary.agents].some(({ total }) => total);

  return (
    <PreviewShell className={styles.shell} title="Dashboard" active="/dashboard">
      {error && <Callout trackingId="dashboard.callout.error" tone="danger" title={error} role="alert" />}
      {nothing ? (
        <Card trackingId="dashboard.card.empty" className="grid justify-items-center gap-3 p-8 text-center">
          <p>Nothing to show yet</p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button trackingId="dashboard.empty.add-host" variant="primary" onClick={() => go("/hosts/")}>
              Add a host
            </Button>
            <Button trackingId="dashboard.empty.create-sandbox" variant="outline" onClick={() => go("/sandboxes/new/")}>
              Create sandbox
            </Button>
          </div>
        </Card>
      ) : (
        <>
          <MetricCardGrid trackingId="dashboard.grid.totals">
            <MetricCard
              trackingId="dashboard.metric.sandboxes"
              emphasis="title"
              title={<a href="/sandboxes/">Sandboxes</a>}
              value={summary ? summary.sandboxes.total : "–"}
              detail={summary && `${summary.sandboxes.installed} on a host`}
              help="A sandbox is a Linux user space that holds agents. You create it once, add agents and their providers, and install it on one or more hosts."
              helpLabel="What is a sandbox?"
            />
            <MetricCard
              trackingId="dashboard.metric.hosts"
              emphasis="title"
              title={<a href="/hosts/">Hosts</a>}
              value={summary ? summary.hosts.total : "–"}
              detail={summary && needAttention(summary.hosts.attention)}
              help="A host is a machine Clawrium reaches over SSH. Sandboxes are installed on hosts, and the agents in them run there."
              helpLabel="What is a host?"
            />
            <MetricCard
              trackingId="dashboard.metric.providers"
              emphasis="title"
              title={<a href="/providers/">Providers</a>}
              value={summary ? summary.providers.total : "–"}
              detail={summary && `${summary.providers.used} used by an agent`}
              help="A provider is a credential an agent uses to reach its model, such as a Codex sign-in or an API key. One provider can be given to any number of agents."
              helpLabel="What is a provider?"
            />
          </MetricCardGrid>
          {activity ? (
            <DataTable
              trackingId="dashboard.table.activity"
              title="Activity"
              columns={columns}
              data={activity.entries}
              pageSize={10}
              searchPlaceholder="Search activity…"
              itemLabel={{ one: "entry", other: "entries" }}
              emptyMessage="No activity yet."
            />
          ) : (
            <p className="text-muted-foreground">{error ? "Unavailable." : "Loading…"}</p>
          )}
        </>
      )}
    </PreviewShell>
  );
}
