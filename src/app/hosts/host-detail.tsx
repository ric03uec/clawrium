"use client";

import Link from "next/link";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { ConfirmDialog } from "@/design-system/confirm-dialog";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { PageHeader } from "@/design-system/page-header";
import { StatusChip } from "@/design-system/status-chip";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Terminal } from "@/design-system/terminal";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";
import { HostSandboxes } from "./host-sandboxes";
import { HostSandboxLogs } from "./host-sandboxes";
import { HostOverview, observationReason } from "./host-overview";

type Operation = {
  id: string;
  type: string;
  status: string;
  started_at?: string;
  duration_ms?: number;
  lines?: string[];
};
type Host = {
  id?: string;
  name?: string;
  address?: string;
  labels?: Record<string, string>;
  platform?: string;
  platform_details?: { os?: string; architecture?: string };
  desired_state?: string;
  actual_state?: string;
  readiness?: string;
  last_checked_at?: string;
  last_observed_at?: string;
  observation_age_seconds?: number;
  account?: string;
  ssh_key_fingerprint?: string;
  machine_identity?: string;
  operations?: Operation[];
  sandboxes?: { name: string; identifier: string }[];
  observation?: {
    reachable?: boolean;
    reason?: string;
    managed_state?: string;
    platform?: { os?: string; architecture?: string };
    cpu?: { logical_cores?: number };
    memory?: { total_bytes?: number };
    disk?: { path?: string; total_bytes?: number; free_bytes?: number };
  };
};
type Identity = {
  update: { name?: string; address?: string; labels?: Record<string, string> };
  token: string;
  candidate?: {
    address?: string;
    machine_identity?: string;
    platform?: string;
  };
};
type DeleteFailure = { reason: string; forceEligible: boolean };

const hostName = (host?: Host | null) => host?.name || host?.id || "";
const format = (value?: string) =>
  value ? new Date(value).toLocaleString() : "never";
const status = (value?: string) =>
  value === "ready" || value === "succeeded"
    ? "online"
    : value === "failed"
      ? "error"
      : value === "unreachable"
        ? "offline"
        : value === "running" || value === "initializing"
          ? "checking"
          : value || "unknown";
const route = (id: string, tab = "overview") =>
  `/hosts/${encodeURIComponent(id)}/${tab}/`;
function subscribeLocation(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
async function errorMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}

export function HostDetail({
  hostId,
  tab,
}: {
  hostId: string;
  tab: "overview" | "sandboxes" | "logs" | "settings";
}) {
  const search = useSyncExternalStore(
    subscribeLocation,
    () => window.location.search,
    () => "",
  );
  const requestedOperation = new URLSearchParams(search).get("operation");
  const [host, setHost] = useState<Host | null>(null);
  const [missing, setMissing] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<Operation[]>([]);
  const [operation, setOperation] = useState<Operation | null>(null);
  const [editor, setEditor] = useState<"rename" | "address" | "labels" | null>(
    null,
  );
  const [value, setValue] = useState("");
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [identityName, setIdentityName] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteName, setDeleteName] = useState("");
  const [deleteFailure, setDeleteFailure] = useState<DeleteFailure | null>(
    null,
  );
  const [cleanup, setCleanup] = useState("");
  const [deleteSandboxes, setDeleteSandboxes] = useState<string[]>([]);
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const options = {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      } as const;
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(hostId)}`,
        options,
      );
      if (response.status === 404) {
        if (!signal?.aborted) setMissing(true);
        return;
      }
      if (!response.ok) {
        if (!signal?.aborted)
          setError("Unable to load this host. Please retry.");
        return;
      }
      const body = await response.json();
      if (!signal?.aborted) {
        setHost(body.host || body);
        setMissing(false);
        setError("");
      }
    },
    [hostId],
  );
  const refreshLogs = useCallback(
    async (signal?: AbortSignal) => {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(hostId)}/logs`,
        { credentials: "same-origin", cache: "no-store", signal },
      );
      if (response.ok && !signal?.aborted) {
        const operations = (await response.json()).operations || [];
        setLogs(operations);
        const accepted =
          requestedOperation &&
          operations.find((item: Operation) => item.id === requestedOperation);
        if (accepted) setOperation(accepted);
      }
    },
    [hostId, requestedOperation],
  );
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      void refresh(controller.signal);
      if (tab === "logs") void refreshLogs(controller.signal);
    };
    load();
    const timer = window.setInterval(load, 1000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [refresh, refreshLogs, tab]);
  const start = async (
    action: "check" | "reinitialize" | "rotate-key" | "operations",
  ) => {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(hostId)}/${action === "operations" ? "operations" : action}`,
        {
          method: "POST",
          credentials: "same-origin",
          headers:
            action === "check"
              ? undefined
              : { "Content-Type": "application/json" },
          body: action === "check" ? undefined : "{}",
        },
      );
      if (!response.ok) throw Error(await errorMessage(response));
      const body = await response.json();
      const item = body.operation || body;
      if (item.id)
        setLogs((current) => [
          item,
          ...current.filter((row) => row.id !== item.id),
        ]);
      const checked = body.host || body;
      if (action === "check" && checked.observation) setHost(checked);
      const reason =
        action === "check" ? observationReason(checked.observation) : "";
      setNotice(
        action === "check"
          ? reason
            ? `Host check: ${reason}`
            : "Host check completed."
          : `${action === "reinitialize" ? "Reinitialize" : action === "rotate-key" ? "SSH key rotation" : "Retry initialization"} operation started; following host logs.`,
      );
      await Promise.all([refresh(), refreshLogs()]);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Unable to start the operation.",
      );
    } finally {
      setBusy(false);
    }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!editor) return;
    let update: Identity["update"];
    try {
      update =
        editor === "rename"
          ? { name: value }
          : editor === "address"
            ? { address: value }
            : { labels: JSON.parse(value) };
    } catch {
      setError("Labels must be a JSON object of string keys and values.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/hosts/${encodeURIComponent(hostId)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 409 && body.confirmationToken) {
        setIdentity({
          update,
          token: body.confirmationToken,
          candidate: body.candidate,
        });
        return;
      }
      if (!response.ok)
        throw Error(body.error || `Request failed (${response.status}).`);
      const changed = body.host || body;
      setHost(changed);
      setEditor(null);
      setNotice("Host updated.");
      const nextId = changed.id || hostId;
      if (nextId !== hostId) window.location.assign(route(nextId, tab));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update the host.",
      );
    } finally {
      setBusy(false);
    }
  };
  const confirmIdentity = async () => {
    const currentName = hostName(host);
    if (!identity || identityName !== currentName) {
      setError(`Type ${currentName} exactly to confirm the intended machine.`);
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/hosts/${encodeURIComponent(hostId)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...identity.update,
          confirmIdentity: identityName,
          confirmationToken: identity.token,
        }),
      });
      if (!response.ok) throw Error(await errorMessage(response));
      const body = await response.json();
      const changed = body.host || body;
      setHost(changed);
      setIdentity(null);
      setEditor(null);
      setNotice("Host updated.");
      const nextId = changed.id || hostId;
      if (nextId !== hostId) window.location.assign(route(nextId, tab));
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update the host.",
      );
    } finally {
      setBusy(false);
    }
  };
  const remove = async (force = false) => {
    const currentName = hostName(host);
    if (!force && deleteName !== currentName) {
      setError(`Type ${currentName} exactly to confirm deletion.`);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(hostId)}${force ? "?force=true" : ""}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sandboxes: deleteSandboxes }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409 && Array.isArray(body.sandboxes)) {
          setDeleteSandboxes(body.sandboxes);
          setDeleteName("");
        }
        setDeleteFailure(
          force
            ? null
            : {
                reason:
                  body.error ||
                  body.message ||
                  `Request failed (${response.status}).`,
                forceEligible: body.forceEligible === true,
              },
        );
        setError(
          body.error || body.message || `Request failed (${response.status}).`,
        );
        return;
      }
      if (!body.deleted || body.name !== currentName) {
        setError("Host deletion did not complete.");
        return;
      }
      if (
        force &&
        typeof body.cleanupCommand === "string" &&
        body.cleanupCommand.trim()
      ) {
        setCleanup(body.cleanupCommand);
        return;
      }
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- this static export requires a document navigation.
      window.location.assign("/hosts/");
    } catch {
      setError("Could not delete the host.");
    } finally {
      setBusy(false);
    }
  };
  const logRows = useMemo(
    () => (logs.length ? logs : host?.operations || []),
    [host?.operations, logs],
  );
  if (missing)
    return (
      <div className="space-y-4">
        <PageHeader
          trackingId="host.not-found.header"
          eyebrow="Hosts"
          title="Host not found"
          description="This host may have been deleted or its address is no longer valid."
        />
        <Link className="ds-link" href="/hosts/">
          All hosts
        </Link>
      </div>
    );
  if (!host) return <p>Loading host…</p>;
  const title = hostName(host);
  const reference = host.id || hostId;
  return (
    <div className="space-y-6">
      <Link className="ds-link" href="/hosts/">
        All hosts
      </Link>
      <PageHeader
        trackingId="host.header"
        eyebrow="Hosts"
        title={title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <code className="app-code">
              {host.address || "Pending verification"}
            </code>
            <StatusChip
              trackingId="host.header.status"
              status={status(host.readiness || host.actual_state)}
              label={host.readiness || host.actual_state || "unknown"}
            />
          </span>
        }
      />
      <TabNav trackingId="host.tab-nav.sections">
        <TabNavItem
          href={route(reference)}
          active={tab === "overview"}
          trackingId="hosts.tab.overview"
        >
          Overview
        </TabNavItem>
        <TabNavItem
          href={route(reference, "sandboxes")}
          active={tab === "sandboxes"}
          trackingId="hosts.tab.sandboxes"
        >
          Sandboxes
        </TabNavItem>
        <TabNavItem
          href={route(reference, "logs")}
          active={tab === "logs"}
          trackingId="hosts.tab.logs"
        >
          Logs
        </TabNavItem>
        <TabNavItem
          href={route(reference, "settings")}
          active={tab === "settings"}
          trackingId="hosts.tab.settings"
        >
          Settings
        </TabNavItem>
      </TabNav>
      {error && (
        <Callout
          trackingId="host.notice.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
      {notice && (
        <Callout
          trackingId="host.notice.status"
          tone="success"
          title={notice}
          role="status"
        />
      )}
      {tab === "overview" && requestedOperation && (
        <Callout
          trackingId="hosts.initialization.following"
          tone="info"
          title="Initialize operation started; following host readiness."
          action={
            <Link
              className="ds-link"
              href={`${route(reference, "logs")}?operation=${encodeURIComponent(requestedOperation)}`}
            >
              View operation log
            </Link>
          }
        >
          Operation: <code>{requestedOperation}</code>
        </Callout>
      )}
      {tab === "overview" && <HostOverview host={host} />}
      {tab === "sandboxes" && (
        <HostSandboxes hostId={reference} hostName={title} />
      )}
      {tab === "logs" && (
        <Logs
          rows={logRows}
          operation={operation}
          setOperation={setOperation}
        />
      )}
      {tab === "logs" && <HostSandboxLogs hostId={reference} />}
      {tab === "settings" && (
        <Settings
          busy={busy}
          openEditor={(kind) => {
            setEditor(kind);
            setValue(
              kind === "rename"
                ? title
                : kind === "address"
                  ? host.address || ""
                  : JSON.stringify(host.labels || {}),
            );
            setError("");
          }}
          check={() => void start("check")}
          action={(kind) => void start(kind)}
          remove={() => {
            setDeleting(true);
            setDeleteName("");
            setDeleteFailure(null);
            setCleanup("");
            setDeleteSandboxes(
              (host.sandboxes || []).map((sandbox) => sandbox.identifier),
            );
          }}
        />
      )}
      {editor && (
        <Dialog open onOpenChange={(open) => !open && !busy && setEditor(null)}>
          <DialogContent trackingId="hosts.dialog.field">
            <DialogHeader>
              <DialogTitle>
                {editor === "rename"
                  ? "Rename host"
                  : editor === "address"
                    ? "Change address"
                    : "Edit labels"}
              </DialogTitle>
              <DialogDescription>
                {editor === "rename"
                  ? "The host keeps its recorded operations and installed sandboxes."
                  : editor === "address"
                    ? "Changing the address verifies the intended machine identity."
                    : "Replace labels with a JSON object."}
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={save} className="grid gap-4">
              <Field
                trackingId="hosts.field.editor"
                label={
                  editor === "rename"
                    ? "Host name"
                    : editor === "address"
                      ? "Address"
                      : "Labels (JSON object)"
                }
                htmlFor="host-editor-value"
              >
                <Input
                  id="host-editor-value"
                  trackingId="hosts.input.editor"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  required
                />
              </Field>
              <DialogFooter>
                <Button
                  trackingId="hosts.button.cancel-edit"
                  type="button"
                  variant="outline"
                  onClick={() => setEditor(null)}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button
                  trackingId="hosts.button.save"
                  type="submit"
                  disabled={busy}
                >
                  Save
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
      {identity && (
        <Dialog open onOpenChange={(open) => !open && setIdentity(null)}>
          <DialogContent trackingId="hosts.dialog.identity">
            <DialogHeader>
              <DialogTitle>Confirm machine identity</DialogTitle>
              <DialogDescription>
                Changing the address found a different machine. Type the current
                host name to confirm this is the intended machine.
              </DialogDescription>
            </DialogHeader>
            <p>Proposed address: {identity.candidate?.address || "unknown"}</p>
            <p>
              Candidate machine identity:{" "}
              {identity.candidate?.machine_identity || "unknown"}
            </p>
            <Field
              trackingId="hosts.field.identity-name"
              label="Current host name"
              htmlFor="identity-name"
            >
              <Input
                id="identity-name"
                trackingId="hosts.input.identity-name"
                value={identityName}
                onChange={(event) => setIdentityName(event.target.value)}
              />
            </Field>
            <DialogFooter>
              <Button
                trackingId="hosts.button.confirm-identity"
                onClick={() => void confirmIdentity()}
                disabled={busy}
              >
                Confirm intended machine
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Dialog
        open={deleting && !cleanup && !deleteFailure}
        onOpenChange={setDeleting}
      >
        <DialogContent trackingId="hosts.confirm-dialog.delete">
          <DialogHeader>
            <DialogTitle>Delete {title}?</DialogTitle>
            <DialogDescription>
              {deleteSandboxes.length
                ? `This will uninstall these sandboxes first: ${deleteSandboxes.join(", ")}.`
                : "This removes the host record and every recorded operation."}
            </DialogDescription>
          </DialogHeader>
          <Field
            trackingId="hosts.field.delete-confirmation"
            label={`Type ${title} to confirm deletion`}
            htmlFor="delete-host-name"
          >
            <Input
              id="delete-host-name"
              trackingId="hosts.input.delete-confirmation"
              value={deleteName}
              onChange={(event) => setDeleteName(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button
              trackingId="hosts.button.delete"
              variant="destructive"
              disabled={busy || deleteName !== title}
              onClick={() => void remove()}
            >
              Delete host
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {deleteFailure?.forceEligible && (
        <ConfirmDialog
          open={deleting && !cleanup}
          onOpenChange={setDeleting}
          trackingId="hosts.confirm-dialog.force-delete"
          tone="destructive"
          title="Force delete host?"
          description="The host was not removed. Forced deletion removes Clawrium's records and shows the machine cleanup command."
          confirmLabel="Force delete host"
          pending={busy}
          error={error}
          onConfirm={() => void remove(true)}
        />
      )}
      {cleanup && (
        <Dialog open onOpenChange={() => {}}>
          <DialogContent trackingId="hosts.dialog.cleanup">
            <DialogHeader>
              <DialogTitle>Clean up the unreachable machine</DialogTitle>
              <DialogDescription>
                Run this command on the unreachable machine to remove Clawrium
                access.
              </DialogDescription>
            </DialogHeader>
            <Terminal
              trackingId="hosts.terminal.cleanup"
              chrome
              title="Machine cleanup"
              lines={[{ text: cleanup, prompt: true }]}
            />
            <Button
              trackingId="hosts.button.copy-cleanup-command"
              onClick={() => void navigator.clipboard.writeText(cleanup)}
            >
              Copy cleanup command
            </Button>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function Logs({
  rows,
  operation,
  setOperation,
}: {
  rows: Operation[];
  operation: Operation | null;
  setOperation: (item: Operation | null) => void;
}) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Host operations</h2>
      {rows.length ? (
        <ul aria-live="polite" className="space-y-2">
          {rows.map((row) => (
            <li
              key={row.id}
              data-operation-id={row.id}
              className="flex flex-wrap items-center gap-2"
            >
              <Button
                trackingId="hosts.button.operation-log"
                variant="ghost"
                onClick={() => setOperation(row)}
              >
                {row.type} · {format(row.started_at)} · {row.duration_ms ?? 0}ms
              </Button>
              <StatusChip
                trackingId="hosts.status.operation"
                status={status(row.status)}
                label={row.status}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p>No operations recorded.</p>
      )}
      <Dialog
        open={!!operation}
        onOpenChange={(open) => !open && setOperation(null)}
      >
        <DialogContent trackingId="hosts.dialog.operation-log">
          <DialogHeader>
            <DialogTitle>{operation?.type} operation log</DialogTitle>
            <DialogDescription>{operation?.id}</DialogDescription>
          </DialogHeader>
          <Terminal
            trackingId="hosts.terminal.operation-log"
            chrome
            title="Operation output"
            lines={(
              operation?.lines || [
                "No log lines were recorded for this operation.",
              ]
            ).map((text) => ({
              text,
              ok: operation?.status === "succeeded",
              err: operation?.status === "failed",
            }))}
          />
        </DialogContent>
      </Dialog>
    </section>
  );
}
function Settings({
  busy,
  openEditor,
  check,
  action,
  remove,
}: {
  busy: boolean;
  openEditor: (kind: "rename" | "address" | "labels") => void;
  check: () => void;
  action: (kind: "reinitialize" | "rotate-key" | "operations") => void;
  remove: () => void;
}) {
  return (
    <div className="space-y-6">
      <ActionList trackingId="hosts.settings.actions" title="Actions">
        <ActionRow
          title="Check status"
          description="Reach the host and refresh its actual state."
          action={
            <Button
              trackingId="hosts.button.check"
              size="sm"
              onClick={check}
              disabled={busy}
            >
              Check host
            </Button>
          }
        />
        <ActionRow
          title="Change address"
          description="Update the SSH address and confirm a changed machine identity."
          action={
            <Button
              trackingId="hosts.button.change-address"
              size="sm"
              variant="outline"
              onClick={() => openEditor("address")}
              disabled={busy}
            >
              Change address
            </Button>
          }
        />
        <ActionRow
          title="Rename"
          description="Change this host's name while preserving its history."
          action={
            <Button
              trackingId="hosts.button.rename"
              size="sm"
              variant="outline"
              onClick={() => openEditor("rename")}
              disabled={busy}
            >
              Rename host
            </Button>
          }
        />
        <ActionRow
          title="Edit labels"
          description="Replace the labels recorded for this host."
          action={
            <Button
              trackingId="hosts.button.edit-labels"
              size="sm"
              variant="outline"
              onClick={() => openEditor("labels")}
              disabled={busy}
            >
              Edit labels
            </Button>
          }
        />
        <ActionRow
          title="Re-apply initialization"
          description="Run initialization again and follow it in Logs."
          action={
            <Button
              trackingId="hosts.button.reinitialize"
              size="sm"
              variant="outline"
              onClick={() => action("reinitialize")}
              disabled={busy}
            >
              Reinitialize host
            </Button>
          }
        />
        <ActionRow
          title="Replace key"
          description="Rotate the managed SSH key and follow it in Logs."
          action={
            <Button
              trackingId="hosts.button.rotate-key"
              size="sm"
              variant="outline"
              onClick={() => action("rotate-key")}
              disabled={busy}
            >
              Rotate SSH key
            </Button>
          }
        />
        <ActionRow
          title="Retry initialization"
          description="Retry the host initialization operation."
          action={
            <Button
              trackingId="hosts.button.retry"
              size="sm"
              variant="outline"
              onClick={() => action("operations")}
              disabled={busy}
            >
              Retry initialization
            </Button>
          }
        />
      </ActionList>
      <ActionList
        trackingId="hosts.settings.danger"
        title="Danger zone"
        tone="danger"
      >
        <ActionRow
          title="Delete host"
          description="Delete the host and its recorded operations. Installed sandboxes are named before confirmation."
          action={
            <Button
              trackingId="hosts.button.delete-open"
              size="sm"
              variant="destructive"
              onClick={remove}
              disabled={busy}
            >
              Delete host
            </Button>
          }
        />
      </ActionList>
    </div>
  );
}
