"use client";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { navigateHost, subscribeLocation } from "./host-location";

import styles from "./hosts.module.css";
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
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { fromRows, type LabelRow, LabelRows, toRows } from "@/app/_components/design-system-pending/label-rows";
import type { LogEntry } from "@/app/_components/step-log";
import { HostLogs, type HostOperation, type SandboxOperation } from "./host-logs";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { PageHeader } from "@/design-system/page-header";
import { Badge } from "@/design-system/badge";
import { HostState } from "./host-state";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { Terminal } from "@/design-system/terminal";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";
import { PendingHostPage, type PendingHost } from "./host-setup";
import { HostSandboxes } from "./host-sandboxes";
import { HostOverview, labelText, observationReason } from "./host-overview";

type Operation = HostOperation;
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
  enrollment_id?: string;
  setup?: string;
  ssh_key_fingerprint?: string;
  machine_identity?: string;
  operations?: Operation[];
  sandboxes?: { name: string; identifier: string }[];
  created_at?: string;
  updated_at?: string;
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
const route = (id: string, tab = "overview") =>
  `/hosts/${encodeURIComponent(id)}/${tab}/`;
async function errorMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}

function withDescription(
  labels: Record<string, string> | undefined,
  description: string,
) {
  const next = { ...labels };
  if (description) next.description = description;
  else delete next.description;
  return next;
}

// What the operation log records about a failed initialization, and what to do.
function initializationFailure(entries: LogEntry[] = []) {
  const failed = entries.find((entry) => entry.result === "failed");
  const check = failed?.detail || failed?.text || "see the operation log";
  if (check.includes("identity"))
    return {
      check,
      next: "Confirm that the address reaches the intended machine. Then change the address in Settings, or delete the host and add it again.",
    };
  if (check.includes("kernel restart")) return { check: "the server restarted while it was running", next: "Retry initialization." };
  return { check, next: "Read the log, correct the cause, then retry." };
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
  const [loadError, setLoadError] = useState("");
  const [confirmAction, setConfirmAction] = useState<
    "reinitialize" | "rotate-key" | null
  >(null);
  const [reviewedName, setReviewedName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<Operation[]>([]);
  const [sandboxLogs, setSandboxLogs] = useState<SandboxOperation[]>([]);
  const [labelRows, setLabelRows] = useState<LabelRow[]>([]);
  const [editor, setEditor] = useState<
    "rename" | "address" | "labels" | "description" | null
  >(null);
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
          setLoadError("Unable to load this host. Please retry.");
        return;
      }
      const body = await response.json();
      if (!signal?.aborted) {
        setHost(body.host || body);
        setMissing(false);
        setLoadError("");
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
        const body = await response.json();
        setLogs(body.operations || []);
        setSandboxLogs(body.sandbox_operations || []);
      }
    },
    [hostId],
  );
  useEffect(() => {
    const controller = new AbortController();
    const load = () => {
      void refresh(controller.signal).catch(() => {
        if (!controller.signal.aborted)
          setLoadError("Unable to load this host. Retrying…");
      });
      if (tab === "logs")
        void refreshLogs(controller.signal).catch(() => {
          if (!controller.signal.aborted)
            setLoadError("Unable to read host logs. Retrying…");
        });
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
      if (action !== "check" && item.id) {
        navigateHost(
          route(hostId, "logs") + "?operation=" + encodeURIComponent(item.id),
        );
      } else await refresh();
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
            : editor === "description"
              ? { labels: withDescription(host?.labels, value.trim()) }
              : {
                  // The description is a label edited on its own.
                  labels: withDescription(
                    fromRows(labelRows),
                    host?.labels?.description || "",
                  ),
                };
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Check the labels.");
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
        setEditor(null);
        setIdentityName("");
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
      if (nextId !== hostId) navigateHost(route(nextId, tab));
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
      if (nextId !== hostId) navigateHost(route(nextId, tab));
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
    if (currentName !== reviewedName) {
      setReviewedName(currentName);
      setDeleteName("");
      setDeleteFailure(null);
      setDeleteSandboxes(
        (host?.sandboxes || []).map((item) => item.identifier).sort(),
      );
      setError(
        "The host name changed. Review the current host before confirming.",
      );
      return;
    }
    if (force && !deleteFailure?.forceEligible) return;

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
          setDeleteFailure(null);
          setError(
            body.error ||
              "Affected sandboxes changed. Review the inventory again.",
          );
          return;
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
      if (force) {
        setError("Forced deletion did not return a cleanup command.");
        return;
      }
      window.sessionStorage.setItem("clawrium.host-deleted", currentName);

      navigateHost("/hosts/");
    } catch {
      setError("Could not delete the host.");
    } finally {
      setBusy(false);
    }
  };
  const followedOperation = host?.operations?.find(
    (item) => item.id === requestedOperation,
  );
  const logRows = useMemo(
    () => (logs.length ? logs : host?.operations || []),
    [host?.operations, logs],
  );
  if (missing && !cleanup && !deleting)
    return (
      <div className="space-y-4">
        <PageHeader
          trackingId="host.not-found.header"
          eyebrow="Hosts"
          title="Host not found"
          description="This host may have been deleted or its address is no longer valid."
        />
        <BackLink trackingId="hosts.link.all" href="/hosts/">
          All hosts
        </BackLink>
      </div>
    );
  if (!host) return <p role="status">{loadError || "Loading host…"}</p>;
  if (host.enrollment_id)
    return <PendingHostPage host={host as PendingHost} onChange={refresh} />;
  const initialization = (host.operations || []).findLast(
    (item) => item.type === "initialize" || item.type === "reinitialize",
  );
  const initializationFailed =
    initialization?.status === "failed" ||
    initialization?.status === "interrupted";
  const failed =
    followedOperation?.status === "failed" &&
    followedOperation.type !== "initialize" &&
    followedOperation.type !== "reinitialize"
      ? followedOperation
      : undefined;
  const failure = initializationFailure(initialization?.entries);
  const title = hostName(host);
  const reference = host.id || hostId;
  return (
    <div className="flex flex-col gap-6">
      <BackLink trackingId="hosts.link.all" href="/hosts/">
        All hosts
      </BackLink>
      <PageHeader
        trackingId="hosts.page-header.detail"
        eyebrow="Hosts"
        title={title}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all"><CodeText>{host.address || "Pending verification"}</CodeText></span>
            <HostState
              value={host.readiness || host.actual_state || "unknown"}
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
          Sandboxes{" "}
          <Badge tone="neutral" trackingId="hosts.badge.sandbox-count">
            {host.sandboxes?.length || 0}
          </Badge>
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
      {loadError && (
        <Callout
          trackingId="hosts.callout.load"
          title={loadError}
          role="alert"
          tone="danger"
        />
      )}
      {error && !deleting && !identity && !editor && (
        <Callout
          trackingId="host.notice.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
      {notice && !deleting && !identity && !editor && (
        <Callout
          trackingId="host.notice.status"
          tone="success"
          title={notice}
          role="status"
        />
      )}
      {tab === "overview" &&
        requestedOperation &&
        followedOperation?.status !== "failed" &&
        !initializationFailed && (
          <Callout
            trackingId="hosts.initialization.following"
            role="status"
            tone={
              followedOperation?.status === "succeeded" ? "success" : "info"
            }
            title={
              followedOperation?.status === "succeeded"
                ? "Host initialized."
                : "Initialize operation started; following host readiness."
            }
            action={
              <a
                className="ds-link"
                href={`${route(reference, "logs")}?operation=${encodeURIComponent(requestedOperation)}`}
              >
                View operation log
              </a>
            }
          />
        )}
      {tab === "overview" && failed && (
        <Callout
          role="alert"
          tone="danger"
          trackingId="hosts.callout.operation-failure"
          title={
            failed.type +
            " failed: " +
            (failed.entries?.find((entry) => entry.result === "failed")?.detail || failed.entries?.find((entry) => entry.result === "failed")?.text || "See the operation log for details.")
          }
        />
      )}
      {tab === "overview" && initialization && initializationFailed && (
        <Callout
          role="alert"
          tone="danger"
          trackingId="hosts.callout.initialization-failure"
          title={`Initialization failed: ${failure.check}.`}
          action={
            <Button
              variant="primary"
              trackingId="hosts.button.retry-failed"
              type="button"
              size="sm"
              onClick={() => void start("operations")}
              disabled={busy}
            >
              Retry initialization
            </Button>
          }
        >
          <p>{failure.next}</p>
          <a
            className="ds-link"
            href={`${route(reference, "logs")}?operation=${encodeURIComponent(initialization.id)}`}
          >
            View operation log
          </a>
        </Callout>
      )}
      {tab === "overview" && (
        <HostOverview
          host={host}
          editDescription={() => {
            setEditor("description");
            setValue(host.labels?.description || "");
            setError("");
          }}
        />
      )}
      {tab === "sandboxes" && (
        <HostSandboxes hostId={reference} hostName={title} />
      )}
      {tab === "logs" && (
        <HostLogs
          key={requestedOperation || ""}
          operations={logRows}
          sandboxOperations={sandboxLogs}
          opened={requestedOperation}
        />
      )}
      {tab === "settings" && (
        <Settings
          host={host}
          busy={busy}
          retry={initializationFailed}
          openEditor={(kind) => {
            setEditor(kind);
            setValue(kind === "rename" ? title : host.address || "");
            const others = { ...host.labels };
            delete others.description;
            setLabelRows(toRows(others));
            setError("");
          }}
          check={() => void start("check")}
          action={(kind) =>
            kind === "operations" ? void start(kind) : setConfirmAction(kind)
          }
          remove={() => {
            setDeleting(true);
            setReviewedName(title);
            setDeleteName("");
            setDeleteFailure(null);
            setCleanup("");
            setDeleteSandboxes(
              (host.sandboxes || []).map((sandbox) => sandbox.identifier),
            );
          }}
        />
      )}
      {confirmAction && (
        <ConfirmDialog
          title={
            confirmAction === "rotate-key"
              ? "Replace SSH key?"
              : "Re-apply initialization?"
          }
          description={
            confirmAction === "rotate-key"
              ? "Replace the managed SSH key on " + title + "."
              : "Run preparation again on " + title + "."
          }
          confirmLabel={
            confirmAction === "rotate-key"
              ? "Rotate SSH key"
              : "Reinitialize host"
          }
          pending={busy}
          onCancel={() => setConfirmAction(null)}
          onConfirm={() => {
            setConfirmAction(null);
            void start(confirmAction);
          }}
        />
      )}
      {editor && !identity && (
        <Dialog open onOpenChange={(open) => !open && !busy && setEditor(null)}>
          <DialogContent trackingId="hosts.dialog.field">
            <DialogHeader>
              <DialogTitle>
                {editor === "rename"
                  ? "Rename host"
                  : editor === "address"
                    ? "Change address"
                    : editor === "description"
                      ? "Edit description"
                      : "Edit labels"}
              </DialogTitle>
              <DialogDescription>
                {editor === "rename"
                  ? "The host keeps its recorded operations and installed sandboxes."
                  : editor === "address"
                    ? "Changing the address verifies the intended machine identity."
                    : editor === "description"
                      ? "A short note shown on this page."
                      : "Labels are key and value pairs recorded with the host."}
              </DialogDescription>
            </DialogHeader>
            {error && (
              <Callout
                trackingId="hosts.callout.edit"
                title={error}
                role="alert"
                tone="danger"
              />
            )}
            <form onSubmit={save} className="grid gap-4">
              {editor === "labels" ? (
                <LabelRows initial={labelRows} onChange={setLabelRows} />
              ) : (
                <Field
                  trackingId="hosts.field.editor"
                  label={
                    editor === "rename"
                      ? "Host name"
                      : editor === "address"
                        ? "Address"
                        : "Description"
                  }
                  htmlFor="host-editor-value"
                  hint={
                    editor === "address"
                      ? "Hostname or IP address. Add :port only if SSH is not on 22."
                      : undefined
                  }
                >
                  <Input
                    id="host-editor-value"
                    trackingId="hosts.input.editor"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    required={editor !== "description"}
                  />
                </Field>
              )}
              <DividedDialogFooter trackingId="hosts.dialog-footer.detail">
                <Button
                  trackingId="hosts.button.cancel-edit"
                  type="button"
                  variant="ghost"
                  onClick={() => setEditor(null)}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  trackingId="hosts.button.save"
                  type="submit"
                  disabled={busy}
                >
                  Save
                </Button>
              </DividedDialogFooter>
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
            {error && (
              <Callout
                trackingId="hosts.callout.identity"
                title={error}
                role="alert"
                tone="danger"
              />
            )}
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
            <DividedDialogFooter trackingId="hosts.dialog-footer.detail">
              <Button
                trackingId="hosts.button.cancel-identity"
                type="button"
                variant="ghost"
                onClick={() => setIdentity(null)}
                disabled={busy}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                trackingId="hosts.button.confirm-identity"
                onClick={() => void confirmIdentity()}
                disabled={busy}
              >
                Confirm intended machine
              </Button>
            </DividedDialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Dialog
        open={deleting}
        onOpenChange={(open) => {
          if (!open && cleanup) {
            navigateHost("/hosts/");
            return;
          }
          setDeleting(open);
        }}
      >
        <DialogContent
          trackingId="hosts.confirm-dialog.delete"
          className={styles.dialog}
        >
          <DialogHeader>
            <DialogTitle>
              {cleanup
                ? "Clean up the unreachable machine"
                : deleteFailure
                  ? deleteSandboxes.length
                    ? "Host deletion failed"
                    : "Delete failed, nothing was removed"
                  : `Delete ${reviewedName}?`}
            </DialogTitle>
            <DialogDescription>
              {cleanup
                ? "Run this command on the unreachable machine to remove Clawrium access."
                : deleteFailure
                  ? deleteFailure.reason
                  : `This removes ${reviewedName}, its host record, and every recorded operation.`}
            </DialogDescription>
          </DialogHeader>
          {!cleanup && deleteSandboxes.length > 0 && (
            <section aria-label="Affected sandboxes">
              <p>
                {deleteFailure?.forceEligible
                  ? "Forced deletion removes these sandbox associations from Clawrium. The accounts and files remain on the machine."
                  : "Delete will uninstall these sandboxes from this host first, including their accounts and files. The sandboxes stay in Clawrium."}
              </p>
              <ul className="list-disc pl-5">
                {deleteSandboxes.map((identifier) => (
                  <li key={identifier}>
                    <a className="ds-link" href={`/sandboxes/${encodeURIComponent(identifier)}/`}>
                      {host.sandboxes?.find((item) => item.identifier === identifier)?.name || identifier}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {error && <p role="status">{error}</p>}
          {!cleanup && !deleteFailure && (
            <>
              <Field
                trackingId="hosts.field.delete-confirmation"
                label={`Type ${reviewedName} to confirm deletion`}
                htmlFor="delete-host-name"
              >
                <Input
                  id="delete-host-name"
                  trackingId="hosts.input.delete-confirmation"
                  value={deleteName}
                  onChange={(event) => setDeleteName(event.target.value)}
                />
              </Field>
              <DividedDialogFooter trackingId="hosts.dialog-footer.detail">
                <Button
                  trackingId="hosts.button.cancel-delete"
                  type="button"
                  variant="ghost"
                  onClick={() => setDeleting(false)}
                  disabled={busy}
                >
                  Cancel
                </Button>
                <Button
                  trackingId="hosts.button.delete"
                  type="button"
                  variant="destructive"
                  onClick={() => void remove()}
                  disabled={busy || deleteName !== reviewedName}
                >
                  Delete host
                </Button>
              </DividedDialogFooter>
            </>
          )}
          {deleteFailure?.forceEligible && !cleanup && (
            <section role="alert" aria-label="Deletion failed">
              <p>Deletion failed: {deleteFailure.reason}</p>
              <p>
                The host was not removed. If it cannot be reached, force
                deletion removes Clawrium&apos;s records and shows the machine
                cleanup command.
              </p>
              <Button
                trackingId="hosts.button.force-delete"
                type="button"
                variant="destructive"
                onClick={() => void remove(true)}
                disabled={busy}
              >
                Force delete host
              </Button>
            </section>
          )}
          {cleanup && (
            <>
              <Terminal
                trackingId="hosts.terminal.cleanup"
                chrome
                title="Machine cleanup"
                lines={[{ text: cleanup, prompt: true }]}
                data-testid="host-cleanup-command"
              />
              <Button
                trackingId="hosts.button.copy-cleanup-command"
                type="button"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(cleanup)
                    .then(() => setError("Cleanup command copied."))
                    .catch(() =>
                      setError("Could not copy the cleanup command."),
                    )
                }
              >
                Copy cleanup command
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Settings({
  host,
  busy,
  openEditor,
  check,
  action,
  remove,
  retry,
}: {
  host: Host;
  retry: boolean;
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
              variant="outline"
              onClick={check}
              disabled={busy}
            >
              Check host
            </Button>
          }
        />
        <ActionRow
          title="Change address"
          description={
            <>
              Update the SSH address and confirm a changed machine identity.
              <span className="block">Address: <CodeText>{host.address || "unknown"}</CodeText></span>
              <span className="block">Machine identity: <CodeText>{host.machine_identity || "not recorded"}</CodeText></span>
            </>
          }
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
          description={
            <>
              Change this host&apos;s name while preserving its history.
              <span className="block">Name: <CodeText>{host.name || host.id}</CodeText></span>
            </>
          }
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
          description={
            <>
              Replace the labels recorded for this host.
              <span className="block">Labels: {labelText(host.labels)}</span>
            </>
          }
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
          description={
            <>
              Rotate the managed SSH key and follow it in Logs.
              <span className="block">Key fingerprint: <CodeText>{host.ssh_key_fingerprint || "not recorded"}</CodeText></span>
            </>
          }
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
        {retry && (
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
        )}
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
              variant="outline"
              className="text-destructive!"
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
