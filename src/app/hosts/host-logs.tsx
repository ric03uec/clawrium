// Everything recorded against a host, its own operations and its sandboxes',
// in one list with the newest first.
import { useState } from "react";
import { Card } from "@/design-system/card";
import { StatusChip } from "@/design-system/status-chip";
import { StepLog, type LogEntry } from "@/app/_components/step-log";
import { formatDuration, formatTime } from "@/app/_components/time";

export type HostOperation = {
  id: string;
  type: string;
  status: string;
  started_at?: string;
  duration_ms?: number;
  lines?: string[];
  entries?: LogEntry[];
};
export type SandboxOperation = {
  id: string;
  sandbox: string;
  sandbox_identifier: string;
  type: string;
  status: string;
  reason?: string;
  warning?: string;
  started_at?: string;
  finished_at?: string;
  lines?: string[];
  entries?: LogEntry[];
};

const names: Record<string, string> = {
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
};
const sandboxNames: Record<string, string> = {
  install: "Install sandbox",
  sync: "Sync sandbox",
  uninstall: "Uninstall sandbox",
  terminal: "Terminal session",
};
// The bundle chip colours a fixed set of words; the label stays ours.
const chips: Record<string, string> = {
  succeeded: "valid",
  running: "checking",
  waiting: "checking",
  failed: "error",
  interrupted: "degraded",
};

export function HostLogs({
  host,
  operations,
  sandboxOperations,
  opened,
}: {
  host: string;
  operations: HostOperation[];
  sandboxOperations: SandboxOperation[];
  // The operation the page address asks to see.
  opened: string | null;
}) {
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const rows = [
    ...operations.map((operation) => ({
      ...operation,
      what: <>{names[operation.type] || operation.type}</>,
      duration: operation.duration_ms,
      note: undefined as string | undefined,
      warned: false,
    })),
    ...sandboxOperations.map((operation) => ({
      ...operation,
      what: (
        <>
          {sandboxNames[operation.type] || operation.type}{" "}
          <a className="ds-link" href={`/sandboxes/${encodeURIComponent(operation.sandbox_identifier)}/`}>
            {operation.sandbox}
          </a>
        </>
      ),
      duration:
        operation.started_at && operation.finished_at
          ? Date.parse(operation.finished_at) - Date.parse(operation.started_at)
          : undefined,
      note: operation.reason || operation.warning || undefined,
      warned: operation.status === "succeeded" && Boolean(operation.warning),
    })),
  ].sort((a, b) => Date.parse(b.started_at || "") - Date.parse(a.started_at || "") || 0);
  // Until someone picks, the one the address names, else a running one.
  const expanded =
    chosen === undefined
      ? (opened ?? rows.find((row) => row.status === "running")?.id ?? null)
      : chosen;
  return (
    <section className="grid gap-2" aria-label="Operations">
      <h2 className="font-[family-name:var(--font-mono)] text-xs uppercase tracking-widest text-muted-foreground">Logs</h2>
      <Card trackingId="hosts.card.logs" className="gap-0 px-4 py-1">
        {!rows.length && <p className="py-3 text-sm">No operations recorded.</p>}
        <ul aria-live="polite">
          {rows.map((row) => (
            <li key={row.id} data-operation-id={row.id} className="border-t border-border first:border-t-0">
              {/* The button covers the row; a link in the name stays above it. */}
              <div className="relative flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
                <button
                  type="button"
                  className="absolute inset-0 w-full cursor-pointer rounded-sm"
                  aria-expanded={expanded === row.id}
                  aria-label={`Log of ${names[row.type] || sandboxNames[row.type] || row.type}, ${formatTime(row.started_at, "waiting")}`}
                  onClick={() => setChosen(expanded === row.id ? null : row.id)}
                />
                <span className="min-w-48 flex-1 text-sm font-medium [&_a]:relative [&_a]:z-10">{row.what}</span>
                <span className="text-xs text-muted-foreground">{formatTime(row.started_at, "waiting")}</span>
                <span className="min-w-14 text-xs text-muted-foreground">
                  {row.status === "running" || row.status === "waiting" || row.duration === undefined ? "—" : formatDuration(row.duration)}
                </span>
                <span className="min-w-28">
                  <StatusChip
                    trackingId="hosts.status-chip.operation"
                    status={row.warned ? "degraded" : chips[row.status] || row.status}
                    label={row.warned ? "warning" : row.status}
                  />
                </span>
              </div>
              {row.note && expanded !== row.id && <p className="pb-2 text-sm text-muted-foreground">{row.note}</p>}
              {expanded === row.id && (
                <div className="pb-3">
                  <StepLog title="Operation output" entries={row.entries} />
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-muted-foreground">
        Same as <code className="font-[family-name:var(--font-mono)]">clawctl host logs {host}</code>. Deleting the host deletes its logs.
      </p>
    </section>
  );
}
