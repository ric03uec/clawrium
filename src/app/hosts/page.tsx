"use client";
import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import { formatTime } from "@/app/_components/time";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { navigateHost, subscribeLocation } from "./host-location";

import {
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import shellStyles from "@/app/_components/narrow-shell.module.css";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { HostDetail } from "./host-detail";
import { HostScript } from "./host-setup";
import { PageHeader } from "@/design-system/page-header";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";
import { Field } from "@/design-system/field";
import { Icon } from "@/design-system/icon";
import { osName } from "./os-name";
import { HostState } from "./host-state";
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
  last_checked_at?: string;
  created_at?: string;
  updated_at?: string;
  operation_running?: boolean;
  observation?: {
    platform?: { version?: string; os?: string; architecture?: string };
  };
  platform?: string;
  enrollment_id?: string;
};
type Setup = { enrollment_id: string; setup: string };
type Sandbox = { hosts: { name: string }[] };

const hostName = (host: Host) => host.name || host.id || "";
const overview = (host: Host) =>
  `/hosts/${encodeURIComponent(host.id || host.name)}/overview/`;
async function responseMessage(response: Response) {
  const body = await response.json().catch(() => ({}));
  return body.error || body.message || `Request failed (${response.status}).`;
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
  const [description, setDescription] = useState("");
  const [editing, setEditing] = useState(true);
  const [aliasError, setAliasError] = useState("");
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
  const refresh = useRef<() => void>(() => {});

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
    let latest = 0;
    let shown = "";
    let running = false;
    const read = async () => {
      window.clearTimeout(timer);
      const current = ++latest;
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
        if (!controller.signal.aborted && current === latest) {
          const list = (hostBody.hosts || []) as Host[];
          running = list.some((host) => host.operation_running);
          // The table returns to its first page on new data, so hand it new
          // data only when something it shows has changed.
          const next = JSON.stringify([list, [...counts]], (key, value) =>
            key === "observation_age_seconds" ? undefined : value,
          );
          if (next !== shown) {
            shown = next;
            setHosts(list);
            setSandboxCounts(counts);
          }
          setLoadError("");
        }
      } catch {
        if (!controller.signal.aborted && current === latest)
          setLoadError("Unable to load the host inventory. Retrying…");
      } finally {
        if (!controller.signal.aborted && current === latest)
          timer = window.setTimeout(read, running ? 1000 : 10000);
      }
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void read();
    };
    refresh.current = () => void read();
    document.addEventListener("visibilitychange", onVisible);
    void read();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(noticeTimer);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  async function requestSetup(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    setAliasError("");
    try {
      const response = await fetch("/api/hosts/setup", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          address,
          user,
          labels: description.trim() ? { description: description.trim() } : {},
          enrollment_id: setup?.enrollment_id,
        }),
      });
      if (!response.ok) {
        const message = await responseMessage(response);
        if (response.status === 409)
          setAliasError("A host with this name already exists.");
        else setNotice(message);
        return;
      }
      setSetup(await response.json());
      setEditing(false);
      refresh.current();
    } catch {
      setNotice("Could not save the host.");
    } finally {
      setBusy(false);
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
        cell: ({ row }) =>
          row.original.address ? (
            <span className="inline-block max-w-[16ch] truncate align-bottom" title={row.original.address}>
              <CodeText>{row.original.address}</CodeText>
            </span>
          ) : (
            "pending address"
          ),
      },
      {
        id: "status",
        header: "Status",
        accessorFn: (host) => host.readiness || host.actual_state || "unknown",
        cell: ({ row }) => (
          <HostState
            value={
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
        id: "os",
        header: "OS",
        accessorFn: (host) =>
          host.enrollment_id
            ? "—"
            : osName(host.observation?.platform?.os, host.observation?.platform?.version) || host.platform || "unknown",
      },
      {
        accessorKey: "last_checked_at",
        header: "Last check",
        cell: ({ row }) =>
          row.original.enrollment_id
            ? "—"
            : formatTime(row.original.last_checked_at),
      },
      {
        accessorKey: "created_at",
        header: "Created",
        cell: ({ row }) => formatTime(row.original.created_at),
      },
      {
        accessorKey: "updated_at",
        header: "Updated",
        cell: ({ row }) => formatTime(row.original.updated_at),
      },
    ],
    [sandboxCounts],
  );
  return (
    <>
      <PageHeader
        trackingId="hosts.page-header.root"
        eyebrow="Fleet"
        title="Hosts"
        description="Manage host connectivity, initialization and operations."
        actions={
          <Button
            trackingId="hosts.button.add"
            type="button"
            icon={<Icon name="plus" size={16} trackingId="hosts.icon.add" />}
            onClick={() => {
              setName("");
              setAddress("");
              setUser("clawrium");
              setDescription("");
              setEditing(true);
              setAliasError("");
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
        className="pending-tight-table"
        columns={hostColumns}
        data={hosts}
        searchPlaceholder="Search hosts…"
        density="compact"
        itemLabel={{ one: "host", other: "hosts" }}
        emptyMessage="No hosts yet. Add a host to install sandboxes on it."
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
          className="max-h-[90vh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl"
        >
          {!editing && (
            <Button
              trackingId="hosts.button.back"
              type="button"
              variant="ghost"
              size="sm"
              className="justify-self-start"
              icon={
                <PendingIcon
                  name="arrow-left"
                  size={16}
                  trackingId="hosts.icon.back"
                />
              }
              onClick={() => setEditing(true)}
            >
              Back
            </Button>
          )}
          <DialogHeader>
            <DialogTitle>Add host</DialogTitle>
            <DialogDescription>
              {editing
                ? "Run a setup script on the new machine once so Clawrium can sign in. Enter the details to get the script."
                : `${name} is saved. Finish now or later from its page.`}
            </DialogDescription>
          </DialogHeader>
          {editing || !setup ? (
            <form onSubmit={requestSetup} className="grid gap-4">
              <Field
                trackingId="hosts.field.name"
                label="Name"
                htmlFor="host-name"
                hint="Unique name for this host."
                error={aliasError}
              >
                <Input
                  id="host-name"
                  placeholder="build-server"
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
                hint="IP address or DNS name reachable over SSH. Add :port only if SSH uses a non-standard port."
              >
                <Input
                  id="host-address"
                  placeholder="192.168.1.100"
                  trackingId="hosts.input.address"
                  value={address}
                  onChange={(event) => setAddress(event.target.value)}
                  required
                />
              </Field>
              <Field
                trackingId="hosts.field.user"
                label="Clawrium account"
                htmlFor="host-user"
                hint="The setup script creates this account on the host. It is not your own login and does not need to exist yet."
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
                trackingId="hosts.field.description"
                label="Description (optional)"
                htmlFor="host-description"
                hint="Shown on the host page."
              >
                <Input
                  id="host-description"
                  placeholder="Build machine in the office"
                  trackingId="hosts.input.description"
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                />
              </Field>
              {addNotice && <p role="alert">{addNotice}</p>}
              <DividedDialogFooter trackingId="hosts.dialog-footer.add">
                <Button
                  trackingId="hosts.button.cancel-add"
                  type="button"
                  variant="ghost"
                  onClick={() => setAddOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  trackingId="hosts.button.request-setup"
                  type="submit"
                  disabled={busy}
                >
                  Add host
                </Button>
              </DividedDialogFooter>
            </form>
          ) : (
            <section aria-label="Host setup" className="grid min-w-0 gap-4">
              <HostScript
                name={name}
                address={address.trim()}
                script={setup.setup}
                account={user || "clawrium"}
              />
              <DividedDialogFooter trackingId="hosts.dialog-footer.add">
                <Button
                  trackingId="hosts.button.done"
                  type="button"
                  onClick={() => setAddOpen(false)}
                >
                  Done
                </Button>
              </DividedDialogFooter>
            </section>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
