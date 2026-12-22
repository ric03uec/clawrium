"use client";

import styles from "./hosts.module.css";

import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";
import { Field } from "@/design-system/field";
import { StatusChip } from "@/design-system/status-chip";
import { Terminal } from "@/design-system/terminal";
import { DataTable } from "@/design-system/data-table";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";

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
  account?: string;
  ssh_port?: number;
  ssh_key_fingerprint?: string;
  machine_identity?: string;
  operations?: Operation[];
  sandboxes?: { name: string; identifier: string; state: string; reason?: string; installed_at?: string }[];
};
type SandboxOperation = Operation & { sandbox: string; host: string; reason?: string; finished_at?: string };
type Setup = { enrollment_id: string; setup: string; expires_at?: string };
type HostUpdate = {
  name?: string;
  address?: string;
  labels?: Record<string, string>;
  confirmIdentity?: string;
  confirmationToken?: string;
};
type IdentityCandidate = {
  address?: string;
  machine_identity?: string;
  platform?: string;
};
type DeleteFailure = {
  host: string;
  reason: string;
  forceEligible: boolean;
};

function hostName(host?: Host | null) {
  return host?.name || host?.id || "";
}
function labelText(labels?: Record<string, string>) {
  const entries = Object.entries(labels || {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  return entries.length
    ? entries.map(([key, value]) => `${key}=${value}`).join(", ")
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
  const timestamp = formatTimestamp(host.last_observed_at);
  return host.observation_age_seconds === undefined
    ? timestamp
    : `${timestamp} (${host.observation_age_seconds}s ago)`;
}
function formatTimestamp(value?: string) {
  if (!value) return "never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
function formatBytes(bytes?: number) {
  if (bytes === undefined) return "unknown";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
function diskText(observation?: Observation) {
  const disk = observation?.disk;
  if (!disk) return "unknown";
  return `${formatBytes(disk.free_bytes)} free of ${formatBytes(disk.total_bytes)}${disk.path ? ` (${disk.path})` : ""}`;
}
function observationFacts(observation?: Observation) {
  if (!observation) return "No observation recorded.";
  return (
    [
      observation.reachable === undefined
        ? ""
        : observation.reachable
          ? "reachable"
          : "unreachable",
      observation.managed_state
        ? `managed state: ${observation.managed_state}`
        : "",
      observation.platform
        ? `${observation.platform.os || "unknown"}/${observation.platform.architecture || "unknown"}`
        : "",
    ]
      .filter(Boolean)
      .join(" · ") || "No observation recorded."
  );
}
function observationReason(observation?: Observation) {
  return (
    observation?.reason ||
    (observation?.managed_state && observation.managed_state !== "present"
      ? `managed state is ${observation.managed_state}`
      : "")
  );
}
function chipStatus(status?: string) {
  if (status === "ready" || status === "succeeded") return "online";
  if (status === "running" || status === "waiting" || status === "initializing")
    return "checking";
  if (status === "failed") return "error";
  if (status === "unreachable") return "offline";
  return status || "unknown";
}

export default function HostsPage() {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("clawrium");
  const [labels, setLabels] = useState("{}");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [selected, setSelected] = useState<Host | null>(null);
  const [logs, setLogs] = useState<Operation[]>([]);
  const [sandboxOperations, setSandboxOperations] = useState<SandboxOperation[]>([]);
  const [selectedSandboxOperationId, setSelectedSandboxOperationId] = useState<string | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [addNotice, setAddNotice] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [deleteNotice, setDeleteNotice] = useState("");
  const [inventoryNotice, setInventoryNotice] = useState("");
  const [identityNotice, setIdentityNotice] = useState("");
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
  const [deleteSandboxes, setDeleteSandboxes] = useState<string[]>([]);
  const [deleteFailure, setDeleteFailure] = useState<DeleteFailure | null>(
    null,
  );
  const [cleanupCommand, setCleanupCommand] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [selectedOperationId, setSelectedOperationId] = useState<string | null>(
    null,
  );
  const [actionOperationId, setActionOperationId] = useState<string | null>(
    null,
  );
  const selectedHost = useRef("");
  const selectedId = useRef("");
  const deletingHost = useRef(false);
  const logsVersion = useRef(0);
  const deleteRequest = useRef(0);
  const setNotice = useCallback(
    (message: string) => {
      if (deleteOpen) setDeleteNotice(message);
      else if (addOpen) setAddNotice(message);
      else setDetailNotice(message);
    },
    [addOpen, deleteOpen],
  );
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
      const reference = selectedId.current || host;
      const response = await fetch(`/api/hosts/${encodeURIComponent(reference)}`, {
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (signal?.aborted || selectedHost.current !== host) return;
      if (response.status === 404 && selectedId.current && !deletingHost.current) {
        selectedId.current = "";
        selectedHost.current = "";
        deleteRequest.current++;
        logsVersion.current++;
        setSelected(null);
        setLogs([]);
        setSelectedOperationId(null);
        setPendingIdentity(null);
        setDeleteOpen(false);
        setDetailOpen(false);
        setName("");
        return;
      }
      if (!response.ok) return;
      const record: Host = (await response.json()).host;
      if (!signal?.aborted && selectedHost.current === host && record) {
        selectedId.current = record.id || reference;
        if (hostName(record) !== host) {
          selectedHost.current = hostName(record);
          setName(hostName(record));
          setDeleteConfirmation("");
          setDeleteFailure(null);
          setPendingIdentity(null);
        }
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
  const selectHost = useCallback((record: Host) => {
    const host = hostName(record);
    if (selectedHost.current === host) {
      setName(host);
      setDetailOpen(true);
      return;
    }
    deleteRequest.current++;
    deletingHost.current = false;
    selectedHost.current = host;
    selectedId.current = record.id || host;
    logsVersion.current++;
    setName(host);
    setSetup(null);
    setSelected(null);
    setLogs([]);
    setSandboxOperations([]);
    setSelectedSandboxOperationId(null);
    setDetailNotice("");
    setBusy(false);
    setDeleteConfirmation("");
    setDeleteFailure(null);
    setCleanupCommand("");
    setSelectedOperationId(null);
    setPendingIdentity(null);
    setIdentityName("");
    setUpdateName("");
    setUpdateAddress("");
    setUpdateLabels("");
    setDetailOpen(true);
  }, []);
  const sandboxProjection = useMemo(() => selected?.sandboxes || [], [selected?.sandboxes]);
  useEffect(() => {
    const host = selectedId.current || name;
    if (!host) return;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const operationLists = await Promise.all(sandboxProjection.map(async (sandbox) => {
          const logsResponse = await fetch(`/api/sandboxes/${encodeURIComponent(sandbox.identifier)}/logs?host=${encodeURIComponent(host)}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal });
          if (!logsResponse.ok) return [] as SandboxOperation[];
          return (await logsResponse.json()).operations || [];
        }));
        if (!controller.signal.aborted && (selectedId.current || name) === host) {
          setSandboxOperations(operationLists.flat());
        }
      } catch { /* a later poll can recover a restarted kernel */ }
    };
    void poll();
    const interval = window.setInterval(() => { void poll(); }, 1000);
    return () => { controller.abort(); window.clearInterval(interval); };
  }, [name, sandboxProjection]);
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
        setActionOperationId(body.operation.id);
        logsVersion.current++;
        setLogs((current) => [
          body.operation,
          ...current.filter((operation) => operation.id !== body.operation.id),
        ]);
      }
      setSetup(null);
      setAddOpen(false);
      setDetailOpen(true);
      setDetailNotice(
        "Initialize operation started; following host readiness.",
      );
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
        setActionOperationId(operation.id);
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
    const selection = deleteRequest.current;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(host)}/check`,
        { method: "POST", credentials: "same-origin" },
      );
      if (selection !== deleteRequest.current || selectedHost.current !== host)
        return;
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
    const selection = deleteRequest.current;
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
      if (selection !== deleteRequest.current || selectedHost.current !== host)
        return;
      if (
        response.status === 409 &&
        body.confirmationToken &&
        !update.confirmationToken
      ) {
        setPendingIdentity({
          update,
          token: body.confirmationToken,
          candidate: body.candidate || {},
        });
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
      setUpdateName("");
      setUpdateAddress("");
      setUpdateLabels("");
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
      setIdentityNotice(
        `Type ${host} exactly to confirm the intended machine.`,
      );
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
        setActionOperationId(operation.id);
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
      (!failure || failure.host !== target || !failure.forceEligible)
    ) {
      setNotice(
        "Forced deletion is available only after an unreachable deletion failure.",
      );
      return;
    }
    const request = ++deleteRequest.current;
    deletingHost.current = true;
    setBusy(true);
    setNotice("");
    if (!force) setDeleteFailure(null);
    try {
      const query = force ? "?force=true" : "";
      const response = await fetch(
        `/api/hosts/${encodeURIComponent(target)}${query}`,
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sandboxes: deleteSandboxes }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (request !== deleteRequest.current) return;
      if (!response.ok) {
        const reason =
          body.error || body.message || `Request failed (${response.status}).`;
        setNotice(reason);
        if (response.status === 409 && Array.isArray(body.sandboxes) && body.sandboxes.every((id: unknown) => typeof id === "string")) {
          setDeleteSandboxes([...body.sandboxes].sort());
          setDeleteConfirmation("");
          setDeleteFailure(null);
          return;
        }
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
      selectedId.current = "";
      logsVersion.current++;
      setSelected(null);
      setLogs([]);
      setName("");
      setDeleteConfirmation("");
      setDeleteFailure(null);
      setCleanupCommand(body.cleanupCommand || "");
      if (body.cleanupCommand) {
        setDeleteNotice(
          `${body.name} was removed from Clawrium. Run the cleanup command on the unreachable machine.`,
        );
      } else {
        setDeleteOpen(false);
        setDetailOpen(false);
        setInventoryNotice(`${body.name} was deleted.`);
      }
      await refreshHosts();
    } catch {
      if (request === deleteRequest.current)
        setNotice("Could not delete the host.");
    } finally {
      if (request === deleteRequest.current) {
        deletingHost.current = false;
        setBusy(false);
      }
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
  async function copySetupBlock() {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.setup);
      setAddNotice("Setup block copied.");
    } catch {
      setAddNotice("Could not copy the setup block.");
    }
  }
  const operationLines = (operation?: Operation | null) =>
    (
      operation?.lines || ["No log lines were recorded for this operation."]
    ).map((text) => ({
      text,
      ok: operation?.status === "succeeded",
      err: operation?.status === "failed",
    }));
  const selectedOperation = selectedOperationId
    ? logs.find((operation) => operation.id === selectedOperationId) || null
    : null;
  const actionFailure = actionOperationId
    ? logs.find(
        (operation) =>
          operation.id === actionOperationId && operation.status === "failed",
      )
    : null;
  const hostColumns = useMemo<ColumnDef<Host, unknown>[]>(
    () => [
      {
        accessorFn: hostName,
        id: "name",
        header: "Name",
        cell: ({ row }) => (
          <Button
            trackingId="hosts.button.select"
            type="button"
            variant="ghost"
            onClick={() => selectHost(row.original)}
          >
            {hostName(row.original)}
          </Button>
        ),
      },
      {
        accessorKey: "address",
        header: "Address",
        cell: ({ row }) => row.original.address || "pending address",
      },
      {
        accessorKey: "readiness",
        header: "Readiness",
        cell: ({ row }) => (
          <StatusChip
            trackingId="hosts.status.readiness"
            status={chipStatus(
              row.original.readiness || row.original.actual_state,
            )}
            label={
              row.original.readiness || row.original.actual_state || "unknown"
            }
          />
        ),
      },
      {
        accessorKey: "last_observed_at",
        header: "Last observation",
        cell: ({ row }) => observedText(row.original),
      },
    ],
    [selectHost],
  );
  return (
    <PreviewShell title="Hosts" subtitle="Host operations" active="/hosts">
      <PageHeader
        trackingId="hosts.page-header.root"
        eyebrow="Operations"
        title="Hosts"
        description="Manage host connectivity, initialization, and recorded operations."
        actions={
          <Button
            trackingId="hosts.button.add"
            type="button"
            onClick={() => {
              selectedHost.current = "";
              selectedId.current = "";
              logsVersion.current++;
              deleteRequest.current++;
              setSelected(null);
              setLogs([]);
              setName("");
              setAddress("");
              setUser("clawrium");
              setLabels("{}");
              setInventoryNotice("");
              setAddNotice("");
              setSetup(null);
              setAddOpen(true);
            }}
          >
            Add host
          </Button>
        }
      />
      <DataTable
        trackingId="hosts.table.list"
        title="Hosts"
        columns={hostColumns}
        data={hosts}
        searchable={false}
        itemLabel={{ one: "host", other: "hosts" }}
        emptyMessage="No hosts enrolled yet."
        onRowClick={selectHost}
      />
      {inventoryNotice && <p role="status">{inventoryNotice}</p>}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent
          trackingId="hosts.dialog.add"
          className={`${styles.dialog} sm:max-w-2xl max-h-[90vh] overflow-y-auto`}
        >
          <DialogHeader>
            <DialogTitle>Add host</DialogTitle>
            <DialogDescription>
              Generate a setup block, validate the enrolled machine, then follow
              initialization live.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={requestSetup} className="grid gap-4">
            <Field
              trackingId="hosts.field.name"
              label="Host name"
              htmlFor="host-name"
            >
              <Input
                id="host-name"
                trackingId="hosts.input.name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </Field>
            <Field
              trackingId="hosts.field.address"
              label="Address"
              htmlFor="host-address"
            >
              <Input
                id="host-address"
                trackingId="hosts.input.address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="host:port"
                required
              />
            </Field>
            <Field
              trackingId="hosts.field.user"
              label="SSH user"
              htmlFor="host-user"
            >
              <Input
                id="host-user"
                trackingId="hosts.input.user"
                value={user}
                onChange={(event) => setUser(event.target.value)}
                required
              />
            </Field>
            <Field
              trackingId="hosts.field.labels"
              label="Labels (JSON object)"
              htmlFor="host-labels"
            >
              <Input
                id="host-labels"
                trackingId="hosts.input.labels"
                value={labels}
                onChange={(event) => setLabels(event.target.value)}
                required
              />
            </Field>
            <Button
              trackingId="hosts.button.request-setup"
              className="justify-self-end"
              type="submit"
              disabled={busy}
            >
              Request setup block
            </Button>
          </form>
          {setup && (
            <section aria-label="Host setup">
              <h3>Run this setup block on {name}</h3>
              <Terminal
                trackingId="hosts.terminal.setup"
                lines={[{ text: setup.setup }]}
                data-testid="host-setup-block"
              />
              <Button
                trackingId="hosts.button.copy-setup"
                type="button"
                onClick={() => void copySetupBlock()}
              >
                Copy setup block
              </Button>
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
          {addNotice && <p role="status">{addNotice}</p>}
        </DialogContent>
      </Dialog>

      <Dialog open={detailOpen && !!displayedHost && !selectedOperationId && !pendingIdentity && !deleteOpen} onOpenChange={setDetailOpen}>
        <DialogContent
          trackingId="hosts.dialog.detail"
          className={`${styles.dialog} sm:max-w-4xl max-h-[90vh] overflow-y-auto`}
        >
          {displayedHost ? (
            <>
              <DialogHeader>
                <DialogTitle>{hostName(displayedHost)}</DialogTitle>
                <DialogDescription>
                  {displayedHost.address || "Pending verification"} ·{" "}
                  {displayedHost.account || "SSH account pending"}
                </DialogDescription>
              </DialogHeader>
              <StatusChip
                trackingId="hosts.status.detail"
                status={chipStatus(displayedHost.readiness)}
                label={displayedHost.readiness || "unknown"}
              />
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
                <section aria-label="Machine" className="space-y-3">
                  <h3>Machine</h3>
                  <KeyValueList trackingId="hosts.key-value.machine">
                    <KeyValueItem label="Platform">
                      {displayedHost.platform || "pending verification"}
                    </KeyValueItem>
                    <KeyValueItem label="Operating system">
                      {displayedHost.platform_details?.os ||
                        displayedHost.observation?.platform?.os ||
                        "unknown"}
                    </KeyValueItem>
                    <KeyValueItem label="CPU">
                      {displayedHost.observation?.cpu?.logical_cores ??
                        "unknown"}{" "}
                      logical cores
                    </KeyValueItem>
                    <KeyValueItem label="Memory">
                      {formatBytes(
                        displayedHost.observation?.memory?.total_bytes,
                      )}
                    </KeyValueItem>
                    <KeyValueItem label="Disk">
                      {diskText(displayedHost.observation)}
                    </KeyValueItem>
                  </KeyValueList>
                </section>
                <section aria-label="Connectivity" className="space-y-3">
                  <h3>Connectivity</h3>
                  <KeyValueList trackingId="hosts.key-value.connectivity">
                    <KeyValueItem label="Address">
                      {displayedHost.address || "pending verification"}
                    </KeyValueItem>
                    <KeyValueItem label="Account">
                      {displayedHost.account || "pending verification"}
                    </KeyValueItem>
                    <KeyValueItem label="Labels">
                      {labelText(displayedHost.labels)}
                    </KeyValueItem>
                    <KeyValueItem label="Desired state">
                      {displayedHost.desired_state || "pending"}
                    </KeyValueItem>
                    <KeyValueItem label="Actual state">
                      {displayedHost.actual_state || "pending"}
                    </KeyValueItem>
                    <KeyValueItem label="Current managed state">
                      {displayedHost.observation?.managed_state || "unknown"}
                    </KeyValueItem>
                    <KeyValueItem label="Last status check">
                      {displayedHost.last_checked_at ? (
                        <time dateTime={displayedHost.last_checked_at}>
                          {formatTimestamp(displayedHost.last_checked_at)}
                        </time>
                      ) : (
                        "never"
                      )}
                    </KeyValueItem>
                    <KeyValueItem label="Last observation">
                      {displayedHost.last_observed_at ? (
                        <time dateTime={displayedHost.last_observed_at}>
                          {observedText(displayedHost)}
                        </time>
                      ) : (
                        "never"
                      )}
                    </KeyValueItem>
                    <KeyValueItem label="Status reason">
                      {observationReason(displayedHost.observation) ||
                        "No failure reported."}
                    </KeyValueItem>
                    {displayedHost.observation?.reachable === false &&
                      displayedHost.last_known_observation && (
                        <KeyValueItem label="Last known state">
                          {observationFacts(
                            displayedHost.last_known_observation,
                          )}
                        </KeyValueItem>
                      )}
                  </KeyValueList>
                </section>
              </div>
              <Button
                trackingId="hosts.button.check"
                className="justify-self-start"
                type="button"
                variant="outline"
                size="sm"
                onClick={check}
                disabled={busy}
              >
                Check host
              </Button>
              <section aria-label="Host sandboxes" className="space-y-3">
                <h3>Sandboxes on this host</h3>
                {displayedHost.sandboxes?.length ? displayedHost.sandboxes.map((sandbox) => {
                  const operations = sandboxOperations.filter((operation) => operation.sandbox === sandbox.name);
                  return <article key={sandbox.identifier} className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>{sandbox.name}</strong>
                      <StatusChip trackingId="hosts.status.sandbox" status={sandbox.state === "installed" ? "online" : sandbox.state === "failed" ? "error" : "checking"} label={sandbox.state} />
                      {sandbox.installed_at && <time dateTime={sandbox.installed_at}>Installed {formatTimestamp(sandbox.installed_at)}</time>}
                    </div>
                    {sandbox.reason && <p>Reason: {sandbox.reason}</p>}
                    {operations.map((operation) => <div key={operation.id} data-operation-id={operation.id} className="space-y-2">
                      <Button trackingId="hosts.button.sandbox-operation-log" type="button" variant="ghost" size="sm" onClick={() => setSelectedSandboxOperationId(operation.id)}>
                        {operation.type} · {operation.status}
                      </Button>
                      {operation.reason && <p>Reason: {operation.reason}</p>}
                      {selectedSandboxOperationId === operation.id && <Terminal trackingId="hosts.terminal.sandbox-operation-log" chrome title={`${sandbox.name} ${operation.type} operation log`} lines={(operation.lines || ["No log lines were recorded for this operation."]).map((text) => ({ text, ok: operation.status === "succeeded", err: operation.status === "failed" }))} />}
                    </div>)}
                  </article>;
                }) : <p>No sandboxes are associated with this host.</p>}
              </section>
              <section aria-label="Actions" className="grid gap-3">
                <h3>Actions</h3>
                <form
                  onSubmit={submitUpdate}
                  className="grid gap-3 sm:grid-cols-2"
                >
                  <Field
                    trackingId="hosts.field.update-name"
                    label="New host name (optional)"
                    htmlFor="update-name"
                  >
                    <Input
                      id="update-name"
                      trackingId="hosts.input.update-name"
                      value={updateName}
                      onChange={(event) => setUpdateName(event.target.value)}
                      placeholder={hostName(displayedHost)}
                    />
                  </Field>
                  <Field
                    trackingId="hosts.field.update-address"
                    label="New address (optional)"
                    htmlFor="update-address"
                  >
                    <Input
                      id="update-address"
                      trackingId="hosts.input.update-address"
                      value={updateAddress}
                      onChange={(event) => setUpdateAddress(event.target.value)}
                      placeholder={displayedHost.address || "host:port"}
                    />
                  </Field>
                  <Field
                    trackingId="hosts.field.update-labels"
                    label="Replacement labels (JSON object, optional)"
                    htmlFor="update-labels"
                  >
                    <Input
                      id="update-labels"
                      trackingId="hosts.input.update-labels"
                      value={updateLabels}
                      onChange={(event) => setUpdateLabels(event.target.value)}
                      placeholder={JSON.stringify(displayedHost.labels || {})}
                    />
                  </Field>
                  <Button
                    trackingId="hosts.button.save"
                    className="self-end justify-self-start"
                    type="submit"
                    disabled={busy}
                  >
                    Save host changes
                  </Button>
                </form>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    trackingId="hosts.button.reinitialize"
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => hostOperation("reinitialize")}
                    disabled={busy}
                  >
                    Reinitialize host
                  </Button>
                  <Button
                    trackingId="hosts.button.rotate-key"
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => hostOperation("rotate-key")}
                    disabled={busy}
                  >
                    Rotate SSH key
                  </Button>

                  <Button
                    trackingId="hosts.button.delete-open"
                    type="button"
                    variant="destructive"
                    onClick={() => {
                      setDeleteSandboxes((displayedHost.sandboxes || []).map((sandbox) => sandbox.identifier).sort());
                      setDeleteConfirmation("");
                      setDeleteFailure(null);
                      setCleanupCommand("");
                      setDeleteOpen(true);
                    }}
                  >
                    Delete host
                  </Button>
                </div>
                {actionFailure && (
                  <p role="alert">
                    {actionFailure.type} failed:{" "}
                    {actionFailure.lines
                      ?.filter((line) => !line.startsWith("workflow "))
                      .at(-1) || "See the operation log for details."}
                  </p>
                )}
                {detailNotice && <p role="status">{detailNotice}</p>}
              </section>
              <section aria-label="SSH identity">
                <h3>SSH identity</h3>
                <p>
                  Clawrium verifies this host with its recorded machine identity
                  and managed SSH key.
                </p>
                <dl>
                  <dt>Machine identity</dt>
                  <dd>{displayedHost.machine_identity || "not recorded"}</dd>
                  <dt>SSH key fingerprint</dt>
                  <dd>{displayedHost.ssh_key_fingerprint || "not recorded"}</dd>
                </dl>
              </section>
              <section aria-label="Host logs">
                <h3>Host logs</h3>
                {logs.length ? (
                  <ul aria-live="polite">
                    {logs.map((operation) => (
                      <li key={operation.id} data-operation-id={operation.id}>
                        <Button
                          trackingId="hosts.button.operation-log"
                          type="button"
                          variant="ghost"
                          onClick={() => setSelectedOperationId(operation.id)}
                        >
                          {operation.type} · {operation.started_at || "waiting"}{" "}
                          · {operation.duration_ms ?? 0}ms
                        </Button>{" "}
                        <StatusChip
                          trackingId="hosts.status.operation"
                          status={chipStatus(operation.status)}
                          label={operation.status}
                        />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>No operations recorded.</p>
                )}
              </section>
            </>
          ) : null}
          <DialogFooter>
            <Button
              trackingId="hosts.button.retry"
              type="button"
              onClick={retry}
              disabled={busy || !displayedHost}
            >
              Retry initialization
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!selectedOperationId}
        onOpenChange={(open) => !open && setSelectedOperationId(null)}
      >
        <DialogContent trackingId="hosts.dialog.operation-log" className={styles.dialog}>
          <DialogHeader>
            <DialogTitle>{selectedOperation?.type} operation log</DialogTitle>
            <DialogDescription>{selectedOperation?.id}</DialogDescription>
          </DialogHeader>
          <Terminal
            trackingId="hosts.terminal.operation-log"
            chrome
            title="Operation output"
            lines={operationLines(selectedOperation)}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent trackingId="hosts.dialog.delete" className={styles.dialog}>
          <DialogHeader>
            <DialogTitle>
              {cleanupCommand
                ? "Clean up the unreachable machine"
                : deleteFailure
                  ? (deleteSandboxes.length ? "Host deletion failed" : "Delete failed, nothing was removed")
                  : `Delete ${deleteName}`}
            </DialogTitle>
            <DialogDescription>
              {cleanupCommand
                ? "Run this command on the unreachable machine to remove Clawrium access."
                : deleteFailure
                  ? deleteFailure.reason
                  : `This removes ${deleteName}, its host record, and every recorded operation.`}
            </DialogDescription>
          </DialogHeader>
          {!cleanupCommand && deleteSandboxes.length > 0 && (
            <section aria-label="Affected sandboxes">
              <p>{deleteFailure?.forceEligible
                ? "Forced deletion removes these sandbox associations from Clawrium. The accounts and files remain on the machine."
                : "Delete will uninstall these sandboxes from this host first, including their accounts and files. The sandboxes stay in Clawrium."}</p>
              <ul>{deleteSandboxes.map((identifier) => <li key={identifier}>{identifier}</li>)}</ul>
            </section>
          )}
          {deleteNotice && <p role="status">{deleteNotice}</p>}
          {!cleanupCommand && !deleteFailure && (
            <>
              <Field
                trackingId="hosts.field.delete-confirmation"
                label={`Type ${deleteName} to confirm deletion`}
                htmlFor="delete-host-name"
              >
                <Input
                  id="delete-host-name"
                  trackingId="hosts.input.delete-confirmation"
                  value={deleteConfirmation}
                  onChange={(event) =>
                    setDeleteConfirmation(event.target.value)
                  }
                />
              </Field>
              <DialogFooter>
                <Button
                  trackingId="hosts.button.delete"
                  type="button"
                  variant="destructive"
                  onClick={() => void deleteHost()}
                  disabled={busy || deleteConfirmation !== deleteName}
                >
                  Delete host
                </Button>
              </DialogFooter>
            </>
          )}
          {deleteFailure?.forceEligible && !cleanupCommand && (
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
                onClick={() => void deleteHost(true)}
                disabled={busy}
              >
                Force delete host
              </Button>
            </section>
          )}
          {cleanupCommand && (
            <>
              <Terminal
                trackingId="hosts.terminal.cleanup"
                chrome
                title="Machine cleanup"
                lines={[{ text: cleanupCommand, prompt: true }]}
                data-testid="host-cleanup-command"
              />
              <Button
                trackingId="hosts.button.copy-cleanup-command"
                type="button"
                onClick={() => void copyCleanupCommand()}
              >
                Copy cleanup command
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={!!pendingIdentity}
        onOpenChange={(open) => {
          if (!open) {
            setPendingIdentity(null);
            setIdentityName("");
          }
        }}
      >
        <DialogContent trackingId="hosts.dialog.identity" className={styles.dialog}>
          <DialogHeader>
            <DialogTitle>Confirm machine identity</DialogTitle>
            <DialogDescription>
              Changing the address found a different machine. Type the current
              host name to confirm this is the intended machine.
            </DialogDescription>
          </DialogHeader>
          <p>
            Proposed address: {pendingIdentity?.candidate.address || "unknown"}
          </p>
          <p>
            Candidate machine identity:{" "}
            {pendingIdentity?.candidate.machine_identity || "unknown"}
          </p>
          <p>
            Candidate platform:{" "}
            {pendingIdentity?.candidate.platform || "unknown"}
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
          {identityNotice && <p role="alert">{identityNotice}</p>}
          <DialogFooter>
            <Button
              trackingId="hosts.button.confirm-identity"
              type="button"
              onClick={confirmIdentity}
              disabled={busy}
            >
              Confirm intended machine
            </Button>
            <Button
              trackingId="hosts.button.cancel-identity"
              type="button"
              variant="outline"
              onClick={() => {
                setPendingIdentity(null);
                setIdentityName("");
                setIdentityNotice("");
              }}
              disabled={busy}
            >
              Cancel update
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PreviewShell>
  );
}
