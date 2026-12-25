"use client";
// The Host step of the create sandbox flow: installs the sandbox on a host and
// shows that install's log until it ends. The install runs on the server, so
// leaving the page does not stop it.
import { useCallback, useEffect, useState } from "react";
import { call, reason, send } from "@/app/agents/shared";
import { go, LeaveButton, moveTo, Problem, sandboxPage, StepActions, type FlowSandbox } from "@/app/_components/create-flow/flow";
import { StepLog, type LogEntry } from "@/app/_components/step-log";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { StatusChip } from "@/design-system/status-chip";
import { printable } from "@/lib/printable";
import { InstallPicker, readyHosts, type ReadyHost } from "../install-picker";

// A later change leaves an installed host waiting for a sync.
export const isInstalled = (host: FlowSandbox["hosts"][number]) => host.state === "installed" || host.state === "configured";

type Operation = { id: string; host: string; type: string; status: string; entries?: LogEntry[] };

export function HostStep({
  sandbox,
  chosen,
  params,
  refresh,
}: {
  sandbox: FlowSandbox;
  // The host the address names.
  chosen: string | null;
  params: Record<string, string | undefined>;
  refresh: () => Promise<unknown>;
}) {
  const [hosts, setHosts] = useState<ReadyHost[] | null>(null);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [busy, setBusy] = useState(false);
  const url = "/api/sandboxes/" + encodeURIComponent(sandbox.identifier);

  const read = useCallback(async () => {
    const [found, logs] = await Promise.all([
      call<{ hosts: ReadyHost[] }>("/api/hosts"),
      call<{ operations: Operation[] }>(url + "/logs"),
      refresh(),
    ]);
    setHosts(found.hosts ?? []);
    setOperations(logs.operations ?? []);
  }, [url, refresh]);
  useEffect(() => {
    let live = true;
    let timer: number;
    async function load() {
      try {
        await read();
        if (live) setReadError("");
      } catch (cause) {
        if (live) setReadError(reason(cause));
      }
      if (live) timer = window.setTimeout(load, 1000);
    }
    timer = window.setTimeout(load, 0);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [read]);

  const host = sandbox.hosts.find((each) => each.name === chosen) ?? sandbox.hosts[0];
  const operation = operations.find((each) => each.host === host?.name && each.type !== "terminal");
  const hostName = host && printable(host.display_name || host.name);
  const installed = Boolean(host && isInstalled(host));
  const without = sandbox.agents.filter((agent) => !(agent.providers ?? []).some((provider) => !provider.removed));

  const install = async (name: string) => {
    setError("");
    setBusy(true);
    try {
      await send(url + "/install", "POST", { host: name });
      setPicking(false);
      moveTo({ ...params, host: name });
      // The buttons wait for the sandbox to show the install.
      await read().catch(() => undefined);
    } catch (cause) {
      setError(reason(cause));
    }
    setBusy(false);
  };

  return (
    <div className="grid grid-cols-1 gap-5">
      <Problem message={error || readError} />
      {!installed && sandbox.agents.length === 0 && <p role="status">This sandbox has no agent. It can be installed, but does nothing until it has one.</p>}
      {!installed && without.map((agent) => (
        <p key={agent.identifier} role="status" className="wrap-anywhere">
          {printable(agent.name)} has no provider, so the agent cannot use a model.
        </p>
      ))}
      {!host ? (
        <>
          <p className="wrap-anywhere">
            Installing <strong>{printable(sandbox.name)}</strong> creates its user on the host, installs its agent and sends one model request to check each agent.
            The install continues if you leave this page.
          </p>
          {hosts && !readyHosts(hosts, sandbox.hosts).length && (
            <p role="status">
              {hosts.length ? "No host is ready." : "There are no hosts yet."} <a className="ds-link" href="/hosts/">Go to Hosts</a>
            </p>
          )}
        </>
      ) : (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="wrap-anywhere">
              {printable(sandbox.name)} on {hostName}
            </span>
            <StatusChip
              trackingId="create-flow.status.host"
              status={host.state === "failed" ? "error" : host.state === "installed" ? (host.warning ? "degraded" : "online") : host.state === "configured" ? "degraded" : "checking"}
              label={host.warning ? `${host.state} · warning` : host.state}
            />
          </p>
          {host.state === "installing" && <p role="status">Installing. It continues if you leave this page.</p>}
          {host.state === "failed" && (
            <Callout trackingId="create-flow.callout.install-failed" tone="danger" title={`The install failed: ${host.reason || "see the log."}`} role="alert" />
          )}
          {host.warning && <p role="status">{host.warning}</p>}
          {operation && <StepLog title={`${operation.type} operation log`} entries={operation.entries} />}
        </>
      )}
      <StepActions>
        {!installed && <LeaveButton label="Finish later" to={sandboxPage(sandbox.identifier)} />}
        {!host && (
          <Button
            trackingId="create-flow.button.install-on-host"
            type="button"
            variant="primary"
            disabled={busy || !hosts || !readyHosts(hosts, sandbox.hosts).length}
            onClick={() => {
              setError("");
              setPicking(true);
            }}
          >
            Install on a host
          </Button>
        )}
        {host?.state === "failed" && (
          <Button trackingId="create-flow.button.install-again" type="button" variant="primary" disabled={busy} onClick={() => void install(host.name)}>
            Install again
          </Button>
        )}
        {installed && (
          <Button trackingId="create-flow.button.done" type="button" variant="primary" onClick={() => go(sandboxPage(sandbox.identifier))}>
            Done — open the sandbox
          </Button>
        )}
      </StepActions>
      <InstallPicker
        sandbox={sandbox}
        hosts={hosts ?? []}
        open={picking}
        onOpenChange={setPicking}
        onPick={(name) => void install(name)}
        pending={busy}
        error={error}
      />
    </div>
  );
}
