"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { DataTable } from "@/design-system/data-table";
import { PickerDialog } from "@/design-system/picker-dialog";
import { StatusChip } from "@/design-system/status-chip";
import { Terminal } from "@/design-system/terminal";

type Install = {
  name: string;
  identifier: string;
  state: string;
  reason?: string;
  warning?: string;
  installed_at?: string;
  agents?: { name: string; identifier: string; type: string; version: string }[];
};
type Sandbox = {
  name: string;
  identifier: string;
  user: string;
  max_install_count: number;
  hosts: { name: string; state: string }[];
};
type Host = {
  id?: string;
  name?: string;
  sandboxes?: Install[];
  operations?: Operation[];
};
type Operation = {
  id: string;
  sandbox?: string;
  type: string;
  status: string;
  reason?: string;
  lines?: string[];
  started_at?: string;
  finished_at?: string;
};
type Row = Install & { user: string; sandbox?: Sandbox };
type Detail = { identifier: string; name: string };

const timestamp = (value?: string) => {
  if (!value) return "never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};
const chipStatus = (state: string) =>
  state === "installed" || state === "succeeded"
    ? "online"
    : state === "failed"
      ? "error"
      : "checking";
async function responseMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}

/** Installed sandbox controls for a single host detail page. */
export function HostSandboxes({
  hostId,
  hostName,
}: {
  hostId: string;
  hostName: string;
}) {
  const [host, setHost] = useState<Host | null>(null);
  const [sandboxes, setSandboxes] = useState<Sandbox[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [uninstall, setUninstall] = useState<Row | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [acceptedOperationId, setAcceptedOperationId] = useState<string | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [actionError, setActionError] = useState("");
  const [reload, setReload] = useState(0);
  const request = useRef(0);

  const read = useCallback(
    async (signal?: AbortSignal) => {
      const revision = ++request.current;
      const options = {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      } as const;
      const [hostResponse, sandboxResponse] = await Promise.all([
        fetch(`/api/hosts/${encodeURIComponent(hostId)}`, options),
        fetch("/api/sandboxes", options),
      ]);
      if (!hostResponse.ok) throw Error(await responseMessage(hostResponse));
      if (!sandboxResponse.ok)
        throw Error(await responseMessage(sandboxResponse));
      const hostBody = await hostResponse.json();
      const sandboxBody = await sandboxResponse.json();
      if (!signal?.aborted && revision === request.current) {
        setHost(hostBody.host);
        setSandboxes(sandboxBody.sandboxes || []);
        setLoadError("");
      }
    },
    [hostId],
  );

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        await read(controller.signal);
      } catch (cause) {
        if (!controller.signal.aborted)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Unable to load host sandboxes.",
          );
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 1000);
      }
    };
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [read, reload]);

  const rows = useMemo<Row[]>(
    () =>
      (host?.sandboxes || []).map((install) => {
        const sandbox = sandboxes.find(
          (item) => item.identifier === install.identifier,
        );
        return { ...install, user: sandbox?.user || "Not recorded", sandbox };
      }),
    [host?.sandboxes, sandboxes],
  );
  const candidates = useMemo(
    () =>
      sandboxes.filter((sandbox) => {
        const present = (host?.sandboxes || []).some(
          (install) => install.identifier === sandbox.identifier,
        );
        return !present && sandbox.hosts.length < sandbox.max_install_count;
      }),
    [host?.sandboxes, sandboxes],
  );

  const selectDetails = (row: Pick<Row, "identifier" | "name">) => {
    setDetail({ identifier: row.identifier, name: row.name });
    setAcceptedOperationId(null);
    setOperations([]);
  };
  useEffect(() => {
    if (!detail) return;
    const controller = new AbortController();
    let revision = 0;
    const readLogs = async () => {
      const current = ++revision;
      try {
        const response = await fetch(
          `/api/sandboxes/${encodeURIComponent(detail.identifier)}/logs?host=${encodeURIComponent(hostId)}`,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!response.ok) throw Error(await responseMessage(response));
        const next = ((await response.json()).operations as Operation[]) || [];
        if (controller.signal.aborted || current !== revision) return;
        setOperations((previous) => {
          const accepted = acceptedOperationId
            ? previous.find((operation) => operation.id === acceptedOperationId)
            : undefined;
          return accepted &&
            !next.some((operation) => operation.id === accepted.id)
            ? [accepted, ...next]
            : next;
        });
        setLoadError("");
      } catch (cause) {
        if (!controller.signal.aborted && current === revision)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Unable to load sandbox operation logs.",
          );
      }
    };
    void readLogs();
    const interval = window.setInterval(() => void readLogs(), 1_000);
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [acceptedOperationId, detail, hostId]);
  const run = async (
    kind: "install" | "sync" | "uninstall",
    sandbox: Sandbox | Row,
  ) => {
    setBusy(true);
    setActionError("");
    try {
      const response = await fetch(
        `/api/sandboxes/${encodeURIComponent(sandbox.identifier)}/${kind}`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ host: hostId }),
        },
      );
      if (!response.ok) throw Error(await responseMessage(response));
      const operation = (await response.json()).operation;
      if (kind !== "uninstall") selectDetails(sandbox as Row);
      if (operation) {
        setAcceptedOperationId(operation.id);
        setOperations((current) => [
          operation,
          ...current.filter((item) => item.id !== operation.id),
        ]);
      }
      setPickerOpen(false);
      setUninstall(null);
      setReload((value) => value + 1);
    } catch (cause) {
      setActionError(
        cause instanceof Error ? cause.message : `Unable to ${kind} sandbox.`,
      );
    } finally {
      setBusy(false);
    }
  };
  const columns: ColumnDef<Row, unknown>[] = [
    {
      accessorKey: "name",
      header: "Sandbox",
      cell: ({ row }) => (
        <a
          href={`/sandboxes/${encodeURIComponent(row.original.identifier)}/overview/`}
        >
          {row.original.name}
        </a>
      ),
    },
    {
      id: "agents",
      header: "Agents",
      accessorFn: (row) => (row.agents ?? []).map((agent) => agent.name).join(", "),
      cell: ({ row }) =>
        row.original.agents?.length ? (
          <div className="flex flex-col gap-1">
            {row.original.agents.map((agent) => (
              <a key={agent.identifier} href={`/agents/${encodeURIComponent(agent.identifier)}/`}>
                {agent.name} ({agent.type} {agent.version})
              </a>
            ))}
          </div>
        ) : (
          "None"
        ),
    },
    { accessorKey: "user", header: "User on this host" },
    {
      accessorKey: "installed_at",
      header: "Last applied",
      cell: ({ row }) => timestamp(row.original.installed_at),
    },
    {
      accessorKey: "state",
      header: "Status",
      cell: ({ row }) => (
        <StatusChip
          trackingId="hosts.sandboxes.status"
          status={chipStatus(row.original.state)}
          label={row.original.state}
        />
      ),
    },
    {
      id: "actions",
      header: "Actions",
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-2">
          <Button
            trackingId="hosts.sandboxes.sync"
            size="sm"
            disabled={busy}
            onClick={() => void run("sync", row.original)}
          >
            Sync
          </Button>
          <Button
            trackingId="hosts.sandboxes.uninstall"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => setUninstall(row.original)}
          >
            Uninstall
          </Button>
          <Button
            trackingId="hosts.sandboxes.details"
            size="sm"
            variant="outline"
            onClick={() => selectDetails(row.original)}
          >
            Show details
          </Button>
        </div>
      ),
    },
  ];

  const error = actionError || loadError;
  return (
    <section className="space-y-4" aria-label="Host sandboxes">
      {error && (
        <Callout
          trackingId="hosts.sandboxes.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
      {rows
        .filter((row) => row.state === "failed" && row.reason)
        .map((row) => (
          <Callout
            key={row.identifier}
            trackingId="hosts.sandboxes.failed"
            tone="danger"
            title={`${row.name}: ${row.reason}`}
          />
        ))}
      {rows
        .filter((row) => row.warning)
        .map((row) => (
          <Callout
            key={row.identifier}
            trackingId="hosts.sandboxes.warning"
            tone="warning"
            title={`${row.name}: ${row.warning}`}
            role="status"
          />
        ))}
      <DataTable
        trackingId="hosts.table.sandboxes"
        title="Sandboxes"
        columns={columns}
        data={rows}
        searchPlaceholder="Search sandboxes…"
        emptyMessage="No sandboxes installed on this host yet."
        itemLabel={{ one: "sandbox", other: "sandboxes" }}
        headerActions={
          <Button
            trackingId="hosts.button.install"
            onClick={() => setPickerOpen(true)}
            disabled={busy}
          >
            Install a sandbox
          </Button>
        }
      />
      <PickerDialog
        trackingId="hosts.picker.install"
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        title={`Install a sandbox on ${hostName}`}
        description="Only sandboxes that are not on this host and are below their max install count are listed."
        items={candidates.map((sandbox) => ({
          id: sandbox.identifier,
          label: sandbox.name,
          detail: sandbox.identifier,
        }))}
        onPick={(id) => {
          const sandbox = candidates.find((item) => item.identifier === id);
          if (sandbox) void run("install", sandbox);
        }}
        confirmLabel="Install"
        searchPlaceholder="Search sandboxes…"
        emptyMessage="No sandbox is waiting to be installed here."
        pending={busy}
        error={error}
      />
      <ConfirmDialog
        trackingId="hosts.dialog.uninstall"
        open={Boolean(uninstall)}
        onOpenChange={(open) => {
          if (!open) setUninstall(null);
        }}
        title="Uninstall sandbox"
        description={
          uninstall
            ? `Uninstall ${uninstall.name} from ${hostName}? Its user and files are removed from this host; the sandbox stays in Clawrium and on its other hosts.`
            : undefined
        }
        confirmLabel="Uninstall"
        tone="destructive"
        pending={busy}
        error={error}
        onConfirm={() => {
          if (uninstall) void run("uninstall", uninstall);
        }}
      />
      {detail && (
        <section aria-label="Sandbox details" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3>
              {rows.find((row) => row.identifier === detail.identifier)?.name ||
                detail.name}{" "}
              details
            </h3>
            <Button
              trackingId="hosts.button.close-details"
              size="sm"
              variant="ghost"
              onClick={() => setDetail(null)}
            >
              Close details
            </Button>
          </div>
          {rows.find((row) => row.identifier === detail.identifier)?.reason && (
            <Callout
              trackingId="hosts.sandboxes.failure"
              tone="danger"
              title={
                rows.find((row) => row.identifier === detail.identifier)
                  ?.reason || ""
              }
            />
          )}
          {operations.length ? (
            operations.map((operation) => (
              <article
                key={operation.id}
                data-operation-id={operation.id}
                className="space-y-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <StatusChip
                    trackingId="hosts.status.operation"
                    status={chipStatus(operation.status)}
                    label={operation.status}
                  />
                  <strong>{operation.type}</strong>
                  <code>{operation.id}</code>
                  {operation.reason && <span>Reason: {operation.reason}</span>}
                </div>
                <Terminal
                  trackingId="hosts.terminal.operation"
                  chrome
                  title={`${detail.name} ${operation.type} operation log`}
                  lines={(
                    operation.lines || [
                      "No log lines were recorded for this operation.",
                    ]
                  ).map((text) => ({
                    text,
                    ok: operation.status === "succeeded",
                    err: operation.status === "failed",
                  }))}
                />
              </article>
            ))
          ) : (
            <p>No operations recorded for this sandbox on this host.</p>
          )}
        </section>
      )}
    </section>
  );
}

/** Host and sandbox operation history for the host Logs tab. */
export function HostSandboxLogs({ hostId }: { hostId: string }) {
  const [operations, setOperations] = useState<Operation[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [error, setError] = useState("");
  const request = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const read = async () => {
      const revision = ++request.current;
      try {
        const hostResponse = await fetch(
          `/api/hosts/${encodeURIComponent(hostId)}`,
          {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          },
        );
        if (!hostResponse.ok) throw Error(await responseMessage(hostResponse));
        // Query the catalogue rather than the current host projection. An
        // uninstall removes that projection row, but its completed operation
        // remains meaningful host history and must stay visible here.
        const catalogueResponse = await fetch("/api/sandboxes", {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (!catalogueResponse.ok)
          throw Error(await responseMessage(catalogueResponse));
        await hostResponse.json();
        const catalogue = ((await catalogueResponse.json()).sandboxes ||
          []) as Sandbox[];
        const sandboxLogs: Operation[] = [];
        // Uninstalled sandboxes still have history. Bound concurrent reads of
        // the per-sandbox log endpoint while collecting this host's records.
        for (let offset = 0; offset < catalogue.length; offset += 8) {
          if (controller.signal.aborted) return;
          const histories = await Promise.all(
            catalogue.slice(offset, offset + 8).map(async (sandbox) => {
              const response = await fetch(
                `/api/sandboxes/${encodeURIComponent(sandbox.identifier)}/logs?host=${encodeURIComponent(hostId)}`,
                {
                  credentials: "same-origin",
                  cache: "no-store",
                  signal: controller.signal,
                },
              );
              if (response.status === 404) return [];
              if (!response.ok) throw Error(await responseMessage(response));
              return (await response.json()).operations as Operation[];
            }),
          );
          sandboxLogs.push(...histories.flat());
        }
        if (!controller.signal.aborted && revision === request.current) {
          setOperations(
            sandboxLogs.sort((a, b) =>
              (b.started_at || "").localeCompare(a.started_at || ""),
            ),
          );
          setError("");
        }
      } catch (cause) {
        if (!controller.signal.aborted && revision === request.current)
          setError(
            cause instanceof Error
              ? cause.message
              : "Unable to load host logs.",
          );
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, 1000);
      }
    };
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [hostId]);
  return (
    <section aria-label="Host sandbox logs" className="space-y-3">
      {error && (
        <Callout
          trackingId="hosts.logs.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
      {operations.map((operation) => (
        <article
          key={operation.id}
          data-operation-id={operation.id}
          className="space-y-2"
        >
          <div className="flex flex-wrap items-center gap-2">
            <StatusChip
              trackingId="hosts.logs.status"
              status={chipStatus(operation.status)}
              label={operation.status}
            />
            <strong>
              {operation.sandbox
                ? `${operation.sandbox} ${operation.type}`
                : operation.type}
            </strong>
            <code>{operation.id}</code>
            {operation.reason && <span>Reason: {operation.reason}</span>}
            <Button
              trackingId="hosts.logs.operation"
              size="sm"
              variant="ghost"
              onClick={() =>
                setExpanded(expanded === operation.id ? null : operation.id)
              }
            >
              {expanded === operation.id ? "Hide log" : "Show log"}
            </Button>
          </div>
          {expanded === operation.id && (
            <Terminal
              trackingId="hosts.logs.terminal"
              chrome
              title={`${operation.type} operation log`}
              lines={(
                operation.lines || [
                  "No log lines were recorded for this operation.",
                ]
              ).map((text) => ({
                text,
                ok: operation.status === "succeeded",
                err: operation.status === "failed",
              }))}
            />
          )}
        </article>
      ))}
      {!error && operations.length === 0 && (
        <p>No sandbox operations recorded for this host.</p>
      )}
    </section>
  );
}
