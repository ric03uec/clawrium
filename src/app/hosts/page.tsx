"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";

type Operation = {
  id: string;
  type: string;
  status: string;
  started_at?: string;
  duration_ms?: number;
  lines?: string[];
};
type Observation = {
  reachable?: boolean;
  reason?: string;
  managed_state?: string;
  platform?: { os?: string; architecture?: string };
  cpu?: { logical_cores?: number };
  memory?: { total_bytes?: number };
  disk?: { path?: string; total_bytes?: number; free_bytes?: number };
};
type Host = {
  id?: string;
  name?: string;
  kind?: string;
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
  observation?: Observation;
  last_known_observation?: Observation;
  operations?: Operation[];
};
type Setup = { enrollment_id: string; setup: string; expires_at?: string };
type HostUpdate = {
  name?: string;
  address?: string;
  labels?: Record<string, string>;
  confirmIdentity?: string;
  confirmationToken?: string;
};
type IdentityCandidate = { address?: string; machine_identity?: string; platform?: string };
type DeleteFailure = {
  host: string;
  reason: string;
  forceEligible: boolean;
};

function hostName(host?: Host | null) {
  return host?.name || host?.id || "";
}
function labelText(labels?: Record<string, string>) {
  return labels
    ? Object.entries(labels)
        .map(([key, value]) => `${key}=${value}`)
        .join(", ") || "none"
    : "none";
}
function sameHosts(left: Host[], right: Host[]) {
  return JSON.stringify(left) === JSON.stringify(right);
}
async function responseMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
}
function observedText(host?: Host | null) {
  if (!host?.last_observed_at) return "never";
  return host.observation_age_seconds === undefined
    ? host.last_observed_at
    : `${host.last_observed_at} (${host.observation_age_seconds}s ago)`;
}
function observationText(observation?: Observation) {
  if (!observation) return "No observation recorded.";
  const details = [];
  if (observation.reachable !== undefined)
    details.push(observation.reachable ? "reachable" : "unreachable");
  if (observation.reason) details.push(observation.reason);
  if (observation.managed_state)
    details.push(`managed state: ${observation.managed_state}`);
  if (observation.platform)
    details.push(
      `platform: ${observation.platform.os || "unknown"}/${observation.platform.architecture || "unknown"}`,
    );
  if (observation.cpu)
    details.push(
      `CPU: ${observation.cpu.logical_cores ?? "unknown"} logical cores`,
    );
  if (observation.memory)
    details.push(
      `Memory: ${observation.memory.total_bytes ?? "unknown"} bytes`,
    );
  if (observation.disk)
    details.push(
      `Disk ${observation.disk.path || "/"}: ${observation.disk.free_bytes ?? "unknown"}/${observation.disk.total_bytes ?? "unknown"} bytes free`,
    );
  return details.join("; ");
}
function observationReason(observation?: Observation) {
  return (
    observation?.reason ||
    (observation?.managed_state && observation.managed_state !== "present"
      ? `managed state is ${observation.managed_state}`
      : "")
  );
}

export default function HostsPage() {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("clawrium");
  const [labels, setLabels] = useState("{}");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [selected, setSelected] = useState<Host | null>(null);
  const [logs, setLogs] = useState<Operation[]>([]);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [updateName, setUpdateName] = useState("");
  const [updateAddress, setUpdateAddress] = useState("");
  const [updateLabels, setUpdateLabels] = useState("");
  const [pendingIdentity, setPendingIdentity] = useState<{
    update: HostUpdate;
    token: string;
    candidate: IdentityCandidate;
  } | null>(null);
  const [identityName, setIdentityName] = useState("");
  const [deleteConfirmation, setDeleteConfirmation] = useState("");
  const [deleteFailure, setDeleteFailure] = useState<DeleteFailure | null>(null);
  const [cleanupCommand, setCleanupCommand] = useState("");
  const selectedHost = useRef("");
  const logsVersion = useRef(0);
  const deleteRequest = useRef(0);
  const refreshHosts = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch("/api/hosts", {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok || signal?.aborted) return;
    const body = await response.json();
    if (!signal?.aborted)
      setHosts((current) =>
        sameHosts(current, body.hosts || []) ? current : body.hosts || [],
      );
  }, []);
  const refreshHost = useCallback(
    async (host: string, signal?: AbortSignal) => {
      if (!host) return;
      const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (signal?.aborted || selectedHost.current !== host || !response.ok)
        return;
      const record = (await response.json()).host;
      if (!signal?.aborted && selectedHost.current === host && record) {
        setSelected(record);
        if (record.operations) setLogs(record.operations);
      }
    },
    [],
  );
  const refreshLogs = useCallback(
    async (host: string, signal?: AbortSignal) => {
      if (!host) return;
      const version = logsVersion.current;
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(host)}/logs`,
        { credentials: "same-origin", cache: "no-store", signal },
      );
      if (signal?.aborted || selectedHost.current !== host || !response.ok)
        return;
      const body = await response.json();
      if (
        !signal?.aborted &&
        selectedHost.current === host &&
        logsVersion.current === version
      )
        setLogs(body.operations || []);
    },
    [],
  );
  const selectHost = useCallback((host: string) => {
    if (selectedHost.current === host) {
      setName(host);
      return;
    }
    deleteRequest.current++;
    selectedHost.current = host;
    logsVersion.current++;
    setName(host);
    setSetup(null);
    setSelected(null);
    setLogs([]);
    setNotice("");
    setBusy(false);
    setDeleteConfirmation("");
    setDeleteFailure(null);
    setCleanupCommand("");
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let polling = false;
    const poll = async () => {
      if (polling || controller.signal.aborted) return;
      polling = true;
      try {
        await Promise.all([
          refreshHosts(controller.signal),
          refreshHost(selectedHost.current, controller.signal),
          refreshLogs(selectedHost.current, controller.signal),
        ]);
      } catch {
        /* next bounded poll recovers a restarted kernel */
      } finally {
        polling = false;
      }
    };
    void poll();
    const id = window.setInterval(() => {
      void poll();
    }, 1000);
    return () => {
      controller.abort();
      window.clearInterval(id);
    };
  }, [refreshHost, refreshHosts, refreshLogs]);
  async function requestSetup(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    let parsedLabels: Record<string, string>;
    try {
      parsedLabels = JSON.parse(labels);
    } catch {
      setNotice("Labels must be a JSON object of string keys and values.");
      setBusy(false);
      return;
    }
    if (
      !parsedLabels ||
      Array.isArray(parsedLabels) ||
      Object.values(parsedLabels).some((value) => typeof value !== "string")
    ) {
      setNotice("Labels must be a JSON object of string keys and values.");
      setBusy(false);
      return;
    }
    try {
      const response = await fetch("/api/hosts/setup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, address, user, labels: parsedLabels }),
      });
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      setSetup(await response.json());
      selectedHost.current = name;
      setNotice("Paste the setup block on the host, then validate it.");
    } catch {
      setNotice("Could not request host setup.");
    } finally {
      setBusy(false);
    }
  }
  async function validate() {
    if (!setup) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(name)}/validate`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enrollment_id: setup.enrollment_id }),
        },
      );
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const body = await response.json();
      setSelected(body.host || body);
      setNotice("Host verified. Initialize when you are ready to register it.");
    } catch {
      setNotice("Could not validate the host.");
    } finally {
      setBusy(false);
    }
  }
  async function initialize() {
    if (!setup) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(name)}/initialize`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enrollment_id: setup.enrollment_id }),
        },
      );
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const body = await response.json();
      setSelected(body.host || selected);
      if (body.operation) {
        logsVersion.current++;
        setLogs((current) => [
          body.operation,
          ...current.filter((operation) => operation.id !== body.operation.id),
        ]);
      }
      setSetup(null);
      setNotice("Initialize operation started; following host readiness.");
      await Promise.all([refreshHosts(), refreshHost(name), refreshLogs(name)]);
    } catch {
      setNotice("Could not start initialization.");
    } finally {
      setBusy(false);
    }
  }
  async function retry() {
    const host = hostName(selected) || name;
    if (!host) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(host)}/operations`,
        { method: "POST", credentials: "same-origin" },
      );
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const body = await response.json();
      const operation = body.operation || body;
      if (operation.id) {
        logsVersion.current++;
        setLogs((current) => [
          operation,
          ...current.filter((item) => item.id !== operation.id),
        ]);
      }
      setNotice("Retry operation started; following host readiness.");
      await Promise.all([refreshHost(host), refreshLogs(host)]);
    } catch {
      setNotice("Could not start retry.");
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    const host = hostName(displayedHost) || name;
    if (!host) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(host)}/check`,
        { method: "POST", credentials: "same-origin" },
      );
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const body = await response.json();
      const checked = body.host || body;
      setSelected(checked);
      const reason = observationReason(checked.observation);
      setNotice(reason ? `Host check: ${reason}` : "Host check completed.");
    } catch {
      setNotice("Could not check the host.");
    } finally {
      setBusy(false);
    }
  }
  async function updateHost(update: HostUpdate) {
    const host = hostName(displayedHost) || name;
    if (!host) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      const body = await response.json().catch(() => ({}));
      if (
        response.status === 409 &&
        body.confirmationToken &&
        !update.confirmationToken
      ) {
        setPendingIdentity({ update, token: body.confirmationToken, candidate: body.candidate || {} });
        setNotice(
          body.error ||
            "Machine identity changed. Confirm the intended machine to continue.",
        );
        return;
      }
      if (!response.ok) {
        setNotice(body.error || `Request failed (${response.status}).`);
        return;
      }
      const changed = body.host || body;
      setSelected(changed);
      selectedHost.current = hostName(changed) || host;
      setName(hostName(changed) || host);
      setUpdateName(hostName(changed) || host);
      setUpdateAddress(changed.address || "");
      setUpdateLabels(JSON.stringify(changed.labels || {}));
      setPendingIdentity(null);
      setIdentityName("");
      setNotice("Host updated.");
      await Promise.all([
        refreshHosts(),
        refreshLogs(hostName(changed) || host),
      ]);
    } catch {
      setNotice("Could not update the host.");
    } finally {
      setBusy(false);
    }
  }
  async function submitUpdate(event: FormEvent) {
    event.preventDefault();
    const update: HostUpdate = {};
    if (updateLabels) {
      let parsedLabels: Record<string, string>;
      try {
        parsedLabels = JSON.parse(updateLabels);
      } catch {
        setNotice("Labels must be a JSON object of string keys and values.");
        return;
      }
      if (
        !parsedLabels ||
        Array.isArray(parsedLabels) ||
        Object.values(parsedLabels).some((value) => typeof value !== "string")
      ) {
        setNotice("Labels must be a JSON object of string keys and values.");
        return;
      }
      update.labels = parsedLabels;
    }
    if (updateName) update.name = updateName;
    if (updateAddress) update.address = updateAddress;
    if (!update.name && !update.address && !update.labels) {
      setNotice("Change a host field before saving.");
      return;
    }
    await updateHost(update);
  }
  async function confirmIdentity() {
    if (!pendingIdentity) return;
    const host = hostName(displayedHost) || name;
    if (identityName !== host) {
      setNotice(`Type ${host} exactly to confirm the intended machine.`);
      return;
    }
    await updateHost({
      ...pendingIdentity.update,
      confirmIdentity: identityName,
      confirmationToken: pendingIdentity.token,
    });
  }
  async function hostOperation(action: "reinitialize" | "rotate-key") {
    const host = hostName(displayedHost) || name;
    if (!host) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(host)}/${action}`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      if (!response.ok) {
        setNotice(await responseMessage(response));
        return;
      }
      const operation = await response.json();
      if (operation.id) {
        logsVersion.current++;
        setLogs((current) => [
          operation,
          ...current.filter((item) => item.id !== operation.id),
        ]);
      }
      setNotice(
        `${action === "reinitialize" ? "Reinitialize" : "SSH key rotation"} operation started; following host logs.`,
      );
      await Promise.all([refreshHost(host), refreshLogs(host)]);
    } catch {
      setNotice(`Could not start ${action}.`);
    } finally {
      setBusy(false);
    }
  }
  const displayedHost =
    selected || hosts.find((host) => hostName(host) === name);
  const deleteName = hostName(displayedHost) || name;
  async function deleteHost(force = false) {
    const target = deleteName;
    const failure = deleteFailure;
    if (!target || deleteConfirmation !== target) {
      setNotice(`Type ${target} exactly to confirm deletion.`);
      return;
    }
    if (
      force &&
      (!failure ||
        failure.host !== target ||
        !failure.forceEligible)
    ) {
      setNotice("Forced deletion is available only after an unreachable deletion failure.");
      return;
    }
    const request = ++deleteRequest.current;
    setBusy(true);
    setNotice("");
    if (!force) setDeleteFailure(null);
    try {
      const query = force ? "?force=true" : "";
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(target)}${query}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      const body = await response.json().catch(() => ({}));
      if (request !== deleteRequest.current) return;
      if (!response.ok) {
        const reason = body.error || body.message || `Request failed (${response.status}).`;
        setNotice(reason);
        if (!force)
          setDeleteFailure({
            host: target,
            reason,
            forceEligible: body.forceEligible === true,
          });
        return;
      }
      if (!body.deleted || body.name !== target) {
        setNotice("Host deletion did not complete.");
        return;
      }
      if (force && typeof body.cleanupCommand !== "string") {
        setNotice("Forced deletion did not return a cleanup command.");
        return;
      }
      if (force && !body.cleanupCommand.trim()) {
        setNotice("Forced deletion returned an empty cleanup command.");
        return;
      }
      selectedHost.current = "";
      logsVersion.current++;
      setSelected(null);
      setLogs([]);
      setName("");
      setDeleteConfirmation("");
      setDeleteFailure(null);
      setCleanupCommand(body.cleanupCommand || "");
      setNotice(
        body.cleanupCommand
          ? `${body.name} was removed from Clawrium. Run the cleanup command on the unreachable machine.`
          : `${body.name} was deleted.`,
      );
      await refreshHosts();
    } catch {
      if (request === deleteRequest.current) setNotice("Could not delete the host.");
    } finally {
      if (request === deleteRequest.current) setBusy(false);
    }
  }
  async function copyCleanupCommand() {
    try {
      await navigator.clipboard.writeText(cleanupCommand);
      setNotice("Cleanup command copied.");
    } catch {
      setNotice("Could not copy the cleanup command.");
    }
  }
  return (
    <PlaceholderPage title="Hosts" route="/hosts">
      <PageHeader
        trackingId="hosts.page-header.root"
        eyebrow="Operations"
        title="Hosts"
        description="Add a host once, verify it before registration, then follow its readiness."
      />
      <Card trackingId="hosts.card.setup">
        <h2>Add a host</h2>
        <form onSubmit={requestSetup}>
          <label htmlFor="host-name">Host name</label>
          <Input
            id="host-name"
            trackingId="hosts.input.name"
            value={name}
            onChange={(event) => selectHost(event.target.value)}
            required
          />
          <label htmlFor="host-address">Address</label>
          <Input
            id="host-address"
            trackingId="hosts.input.address"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="host:port"
            required
          />
          <label htmlFor="host-user">SSH user</label>
          <Input
            id="host-user"
            trackingId="hosts.input.user"
            value={user}
            onChange={(event) => setUser(event.target.value)}
            required
          />
          <label htmlFor="host-labels">Labels (JSON object)</label>
          <Input
            id="host-labels"
            trackingId="hosts.input.labels"
            value={labels}
            onChange={(event) => setLabels(event.target.value)}
            required
          />
          <Button
            trackingId="hosts.button.request-setup"
            type="submit"
            disabled={busy}
          >
            Request setup block
          </Button>
        </form>
        {setup && (
          <section aria-label="Host setup">
            <h3>Run this setup block on {name}</h3>
            <pre data-testid="host-setup-block">{setup.setup}</pre>
            {setup.expires_at && (
              <p>
                Expires: <time>{setup.expires_at}</time>
              </p>
            )}
            <Button
              trackingId="hosts.button.validate"
              type="button"
              onClick={validate}
              disabled={busy}
            >
              Validate host
            </Button>
            <Button
              trackingId="hosts.button.initialize"
              type="button"
              onClick={initialize}
              disabled={busy}
            >
              Initialize host
            </Button>
          </section>
        )}
        {notice && <p role="status">{notice}</p>}
      </Card>
      <Card trackingId="hosts.card.details">
        <h2>Selected host</h2>
        {displayedHost ? (
          <>
            <dl>
              <dt>Name</dt>
              <dd>{hostName(displayedHost)}</dd>
              <dt>Kind</dt>
              <dd>{displayedHost.kind || "host"}</dd>
              <dt>Address</dt>
              <dd>{displayedHost.address || "pending verification"}</dd>
              <dt>Labels</dt>
              <dd>{labelText(displayedHost.labels)}</dd>
              <dt>Platform</dt>
              <dd>
                {displayedHost.platform || "pending verification"}
                {displayedHost.platform_details &&
                  ` (${displayedHost.platform_details.os || "unknown"}/${displayedHost.platform_details.architecture || "unknown"})`}
              </dd>
              <dt>Desired state</dt>
              <dd>{displayedHost.desired_state || "pending"}</dd>
              <dt>Actual state</dt>
              <dd>{displayedHost.actual_state || "pending"}</dd>
              <dt>Readiness</dt>
              <dd>{displayedHost.readiness || "unknown"}</dd>
              <dt>Last checked</dt>
              <dd>{displayedHost.last_checked_at || "never"}</dd>
              <dt>Last observed</dt>
              <dd>{observedText(displayedHost)}</dd>
              <dt>Observation</dt>
              <dd>{observationText(displayedHost.observation)}</dd>
              {displayedHost.observation?.reachable === false &&
                displayedHost.last_known_observation && (
                  <>
                    <dt>Last known state</dt>
                    <dd>
                      {observationText(displayedHost.last_known_observation)}
                    </dd>
                  </>
                )}
            </dl>
            <Button
              trackingId="hosts.button.check"
              type="button"
              onClick={check}
              disabled={busy}
            >
              Check host
            </Button>
            <form onSubmit={submitUpdate}>
              <h3>Update host</h3>
              <label htmlFor="update-name">New host name (optional)</label>
              <Input
                id="update-name"
                trackingId="hosts.input.update-name"
                value={updateName}
                onChange={(event) => setUpdateName(event.target.value)}
                placeholder={hostName(displayedHost)}
              />
              <label htmlFor="update-address">New address (optional)</label>
              <Input
                id="update-address"
                trackingId="hosts.input.update-address"
                value={updateAddress}
                onChange={(event) => setUpdateAddress(event.target.value)}
                placeholder={displayedHost.address || "host:port"}
              />
              <label htmlFor="update-labels">
                Replacement labels (JSON object, optional)
              </label>
              <Input
                id="update-labels"
                trackingId="hosts.input.update-labels"
                value={updateLabels}
                onChange={(event) => setUpdateLabels(event.target.value)}
                placeholder={JSON.stringify(displayedHost.labels || {})}
              />
              <Button trackingId="hosts.button.save" type="submit" disabled={busy}>
                Save host changes
              </Button>
            </form>
            <Button
              trackingId="hosts.button.reinitialize"
              type="button"
              onClick={() => hostOperation("reinitialize")}
              disabled={busy}
            >
              Reinitialize host
            </Button>
            <Button
              trackingId="hosts.button.rotate-key"
              type="button"
              onClick={() => hostOperation("rotate-key")}
              disabled={busy}
            >
              Rotate SSH key
            </Button>
            <section aria-label="Delete host">
              <h3>Delete host</h3>
              <p>
                Delete <strong>{hostName(displayedHost)}</strong> from Clawrium.
                This cleans the machine before its host record and logs are removed.
              </p>
              <label htmlFor="delete-host-name">
                Type {hostName(displayedHost)} to confirm deletion
              </label>
              <Input
                id="delete-host-name"
                trackingId="hosts.input.delete-confirmation"
                value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.target.value)}
              />
              <Button
                trackingId="hosts.button.delete"
                type="button"
                onClick={() => void deleteHost()}
                disabled={busy || deleteConfirmation !== hostName(displayedHost)}
              >
                Delete host
              </Button>
              {deleteFailure?.host === hostName(displayedHost) &&
                deleteFailure.forceEligible && (
                <section role="alert" aria-label="Deletion failed">
                  <p>Deletion failed: {deleteFailure.reason}</p>
                  <p>
                    The host was not removed. If it cannot be reached, you can
                    remove Clawrium&apos;s records and clean the machine manually.
                  </p>
                  <Button
                    trackingId="hosts.button.force-delete"
                    type="button"
                    onClick={() => void deleteHost(true)}
                    disabled={busy}
                  >
                    Force delete host
                  </Button>
                </section>
              )}
            </section>
          </>
        ) : (
          <p>Select or validate a host to inspect its state.</p>
        )}
        {cleanupCommand && (
          <section aria-label="Forced deletion cleanup">
            <h3>Clean up the unreachable machine</h3>
            <p>Run this command on the machine to remove Clawrium access.</p>
            <pre data-testid="host-cleanup-command">{cleanupCommand}</pre>
            <Button
              trackingId="hosts.button.copy-cleanup-command"
              type="button"
              onClick={() => void copyCleanupCommand()}
            >
              Copy cleanup command
            </Button>
          </section>
        )}
        <Button
          trackingId="hosts.button.retry"
          type="button"
          onClick={retry}
          disabled={busy || !displayedHost}
        >
          Retry initialization
        </Button>
        {pendingIdentity && (
          <section role="dialog" aria-label="Confirm machine identity">
            <h3>Confirm machine identity</h3>
            <p>
              Changing the address found a different machine. Type the current
              host name to confirm this is the intended machine.
            </p>
            <p>Proposed address: {pendingIdentity.candidate.address || "unknown"}</p>
            <p>Candidate machine identity: {pendingIdentity.candidate.machine_identity || "unknown"}</p>
            <p>Candidate platform: {pendingIdentity.candidate.platform || "unknown"}</p>
            <label htmlFor="identity-name">Current host name</label>
            <Input
              id="identity-name"
              trackingId="hosts.input.identity-name"
              value={identityName}
              onChange={(event) => setIdentityName(event.target.value)}
            />
            <Button trackingId="hosts.button.confirm-identity" type="button" onClick={confirmIdentity} disabled={busy}>
              Confirm intended machine
            </Button>
            <Button
              trackingId="hosts.button.cancel-identity"
              type="button"
              onClick={() => {
                setPendingIdentity(null);
                setIdentityName("");
              }}
              disabled={busy}
            >
              Cancel update
            </Button>
          </section>
        )}
        <h2>Host logs</h2>
        <ul aria-live="polite">
          {logs.map((operation) => (
            <li key={operation.id} data-operation-id={operation.id}>
              <code>{operation.id}</code>{" "}
              <strong>
                {operation.type} {operation.status}
              </strong>{" "}
              <time>{operation.started_at || "waiting"}</time>{" "}
              {operation.duration_ms ?? 0}ms
              <ul>
                {(operation.lines || []).map((line, index) => (
                  <li key={index}>{line}</li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </Card>
      <Card trackingId="hosts.card.enrolled">
        <h2>Enrolled hosts</h2>
        <ul>
          {hosts.map((host) => (
            <li key={hostName(host)}>
              <Button
                trackingId="hosts.button.select"
                type="button"
                variant="ghost"
                onClick={() => selectHost(hostName(host))}
              >
                {hostName(host)}
              </Button>{" "}
              {host.address || "pending address"} —{" "}
              {host.readiness || "unknown"}, last observed {observedText(host)}
            </li>
          ))}
        </ul>
      </Card>
    </PlaceholderPage>
  );
}
