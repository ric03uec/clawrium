"use client";
import { navigateHost, subscribeLocation } from "./host-location";

import styles from "./hosts.module.css";

import {
  FormEvent,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import shellStyles from "@/app/_components/narrow-shell.module.css";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { HostDetail } from "./host-detail";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";
import { Field } from "@/design-system/field";
import { StatusChip } from "@/design-system/status-chip";
import { Terminal } from "@/design-system/terminal";
import { DataTable } from "@/design-system/data-table";
import { Callout } from "@/design-system/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";

type Host = {
  id?: string;
  name: string;
  address?: string;
  readiness?: string;
  actual_state?: string;
  last_observed_at?: string;
  observation_age_seconds?: number;
};
type Setup = { enrollment_id: string; setup: string; expires_at?: string };
type Sandbox = { hosts: { name: string }[] };

const hostName = (host: Host) => host.name || host.id || "";
const overview = (host: Host) =>
  `/hosts/${encodeURIComponent(host.id || host.name)}/overview/`;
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
function chipStatus(status?: string) {
  if (status === "ready" || status === "succeeded") return "online";
  if (status === "running" || status === "waiting" || status === "initializing")
    return "checking";
  if (status === "failed") return "error";
  if (status === "unreachable") return "offline";
  return status || "unknown";
}
function hostRoute(path: string) {
  const parts = path.split("/").filter(Boolean);
  if (parts[0] !== "hosts" || !parts[1]) return null;
  const tab = ["overview", "sandboxes", "logs", "settings"].includes(parts[2])
    ? (parts[2] as "overview" | "sandboxes" | "logs" | "settings")
    : "overview";
  return { id: decodeURIComponent(parts[1]), tab };
}

export default function HostsPage() {
  const pathname = useSyncExternalStore(
    subscribeLocation,
    () => window.location.pathname,
    () => "/hosts/",
  );
  const route = hostRoute(pathname);
  return (
    <PreviewShell
      title="Hosts"
      subtitle="Host operations"
      active="/hosts"
      className={shellStyles.shell}
    >
      {route ? (
        <HostDetail key={route.id} hostId={route.id} tab={route.tab} />
      ) : (
        <HostInventory />
      )}
    </PreviewShell>
  );
}
function HostInventory() {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [user, setUser] = useState("clawrium");
  const [labels, setLabels] = useState("{}");
  const [setup, setSetup] = useState<Setup | null>(null);
  const [hosts, setHosts] = useState<Host[]>([]);
  const [sandboxCounts, setSandboxCounts] = useState<Map<string, number>>(
    new Map(),
  );
  const [addOpen, setAddOpen] = useState(false);
  const [addNotice, setNotice] = useState("");
  const [deleted, setDeleted] = useState("");
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const confirmed = window.sessionStorage.getItem("clawrium.host-deleted");
    const noticeTimer = window.setTimeout(() => {
      if (confirmed) {
        setDeleted(confirmed);
        window.sessionStorage.removeItem("clawrium.host-deleted");
      }
    }, 0);
    const controller = new AbortController();
    let timer: number;
    const read = async () => {
      try {
        const options = {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        } as const;
        const [hostsResponse, sandboxesResponse] = await Promise.all([
          fetch("/api/hosts", options),
          fetch("/api/sandboxes", options),
        ]);
        if (!hostsResponse.ok || !sandboxesResponse.ok)
          throw Error("Unable to load the host inventory.");
        const [hostBody, sandboxBody] = await Promise.all([
          hostsResponse.json(),
          sandboxesResponse.json(),
        ]);
        const counts = new Map<string, number>();
        for (const sandbox of (sandboxBody.sandboxes || []) as Sandbox[]) {
          for (const host of sandbox.hosts)
            counts.set(host.name, (counts.get(host.name) || 0) + 1);
        }
        if (!controller.signal.aborted) {
          setHosts(hostBody.hosts || []);
          setSandboxCounts(counts);
          setLoadError("");
        }
      } catch {
        if (!controller.signal.aborted)
          setLoadError("Unable to load the host inventory. Retrying…");
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, 1000);
      }
    };
    void read();
    return () => {
      window.clearTimeout(noticeTimer);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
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
      typeof parsedLabels !== "object" ||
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
      const id = body.operation?.id;
      if (typeof id !== "string" || !id)
        throw Error("Missing initialization operation");
      navigateHost(
        overview(body.host || { name }) +
          "?operation=" +
          encodeURIComponent(id),
      );
    } catch {
      setNotice("Could not start initialization.");
    } finally {
      setBusy(false);
    }
  }
  async function copySetupBlock() {
    if (!setup) return;
    try {
      await navigator.clipboard.writeText(setup.setup);
      setNotice("Setup block copied.");
    } catch {
      setNotice("Could not copy the setup block.");
    }
  }
  const hostColumns = useMemo<ColumnDef<Host, unknown>[]>(
    () => [
      {
        accessorFn: hostName,
        id: "name",
        header: "Name",
        cell: ({ row }) => (
          <a
            data-i7n-name="hosts.link.host"
            className="ds-link font-medium"
            href={overview(row.original)}
          >
            {hostName(row.original)}
          </a>
        ),
      },
      {
        accessorKey: "address",
        header: "Address",
        cell: ({ row }) => row.original.address || "pending address",
      },
      {
        accessorKey: "readiness",
        header: "Status",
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
        id: "sandboxes",
        header: "Sandboxes",
        accessorFn: (host) => sandboxCounts.get(host.id || host.name) || 0,
      },
      {
        accessorKey: "last_observed_at",
        header: "Last observation",
        cell: ({ row }) => observedText(row.original),
      },
    ],
    [sandboxCounts],
  );
  return (
    <>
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
              setName("");
              setAddress("");
              setUser("clawrium");
              setLabels("{}");
              setNotice("");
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
        onRowClick={(host) => navigateHost(overview(host))}
      />
      {deleted && (
        <Callout
          trackingId="hosts.callout.deleted"
          role="status"
          title={deleted + " was deleted."}
        />
      )}
      {loadError && (
        <Callout
          trackingId="hosts.callout.inventory"
          role="alert"
          title={loadError}
          tone="danger"
        />
      )}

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
              hint="Hostname, FQDN (such as a Tailscale name) or IP address. Add :port only if SSH is not on 22."
            >
              <Input
                id="host-address"
                trackingId="hosts.input.address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="host.example.ts.net"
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
    </>
  );
}
