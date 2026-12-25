"use client";
import { printable } from "@/lib/printable";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  useSyncExternalStore,
} from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { PreviewShell } from "@/app/_components/preview-shell";
import { AgentKind, AgentLink, AgentState, call, DeleteAgent, reason, type Agent, type AgentType } from "@/app/agents/shared";
import styles from "@/app/_components/narrow-shell.module.css";
import { ActionList, ActionRow } from "@/design-system/action-list";
import { Button } from "@/design-system/button";
import { Card } from "@/design-system/card";
import { Callout } from "@/design-system/callout";
import { ConfirmDialog } from "@/app/_components/design-system-pending/confirm-dialog";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { Fingerprint } from "@/app/_components/design-system-pending/fingerprint";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { fromRows, LabelRows, toRows, type LabelRow } from "@/app/_components/design-system-pending/label-rows";
import { CreateLayout, SideLayout } from "@/app/_components/design-system-pending/create-layout";
import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import { Checklist, ChecklistItem } from "@/design-system/checklist";
import { Eyebrow } from "@/design-system/eyebrow";
import { configuration, listed } from "./configuration";
import { formatTime } from "@/app/_components/time";
import { useFlash } from "@/app/_components/flash";
import { Icon } from "@/design-system/icon";
import { DataTable } from "@/design-system/data-table";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PickerDialog } from "@/design-system/picker-dialog";
import { StatusChip } from "@/design-system/status-chip";
import { TabNav, TabNavItem } from "@/design-system/tab-nav";
import { StatusLegend } from "@/design-system/status-legend";
import { Topology } from "./topology";
import { StepLog, type LogEntry } from "@/app/_components/step-log";
import { SshSession } from "./ssh-session";
import { Textarea } from "@/design-system/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";
type Host = {
  name: string;
  display_name?: string;
  address?: string;
  state: string;
  reason?: string;
  warning?: string;
  installed_at?: string;
  key_fingerprint?: string;
};
type Sandbox = {
  name: string;
  identifier: string;
  description: string;
  labels: Record<string, string>;
  max_install_count: number;
  user: string;
  key_fingerprint: string;
  key_generated_at?: string;
  created_at?: string;
  hosts: Host[];
  agents?: SandboxAgent[];
};
type SandboxAgent = {
  name: string;
  identifier: string;
  type: string;
  state: string;
  state_reason: string;
  default_provider: string;
  warning?: string;
  version?: string;
  providers?: { name: string; removed?: boolean }[];
};
const agentColumns: ColumnDef<SandboxAgent>[] = [
  {
    accessorKey: "name",
    header: "Agent",
    cell: ({ row }) => (
      <a className="ds-link" href={"/agents/" + encodeURIComponent(row.original.identifier) + "/"}>
        {printable(row.original.name)}
      </a>
    ),
  },
  { accessorKey: "type", header: "Type", cell: ({ row }) => <AgentKind type={row.original.type} /> },
  { accessorKey: "version", header: "Version", cell: ({ row }) => <CodeText>{row.original.version}</CodeText> },
  {
    id: "providers",
    header: "Providers",
    accessorFn: (a) => (a.providers ?? []).map((provider) => printable(provider.name)).join(", ") || "none",
    cell: ({ row }) =>
      row.original.providers?.length ? (
        <span className="flex flex-wrap gap-2">
          {row.original.providers.map((provider) =>
            provider.removed ? (
              <span key={provider.name}>{printable(provider.name)}</span>
            ) : (
              <a key={provider.name} className="ds-link" href={`/providers/${encodeURIComponent(provider.name)}/`}>{printable(provider.name)}</a>
            ),
          )}
        </span>
      ) : (
        <span className="text-destructive">none</span>
      ),
  },
  {
    id: "default",
    header: "Default provider",
    accessorFn: (a) => printable(a.default_provider) || "None",
    cell: ({ row }) =>
      row.original.default_provider ? (
        <a className="ds-link" href={`/providers/${encodeURIComponent(row.original.default_provider)}/`}>{printable(row.original.default_provider)}</a>
      ) : (
        "None"
      ),
  },
  {
    id: "state",
    header: "State",
    accessorFn: (a) => (a.warning ? "warning" : a.state),
    cell: ({ row }) => <AgentState agent={row.original} />,
  },
];
type Form = {
  name: string;
  description: string;
  maximum: string;
  labels: LabelRow[];
};
type Operation = {
  id: string;
  host: string;
  type: string;
  status: string;
  reason?: string;
  lines?: string[];
  entries?: LogEntry[];
  warning?: string;
};
type Removal =
  | { kind: "uninstall"; host: Host }
  | { kind: "delete"; identifier: string; name: string; hosts: string[]; agents: string[] };
const blank: Form = { name: "", description: "", maximum: "", labels: [] };
const deletedKey = "clawrium.sandbox-deleted";
const notFound = "Sandbox not found. It may have been deleted.";
const meaning: Record<string, string> = {
  installed: "Installed and up to date.",
  configured: "Changes are not yet on this host. Sync to apply them.",
  installing: "An operation is running.",
  failed: "The last operation failed. The host may be partly set up.",
};
const chip = (host: { state: string; warning?: string }) =>
  host.state === "failed" ? "error" : host.state === "configured" || host.warning ? "degraded" : host.state === "installed" ? "online" : "checking";
function subscribeLocation(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
function parseRoute(path: string) {
  const parts = path.split("/").filter(Boolean);
  const index = parts.indexOf("sandboxes");
  const identifier =
    index < 0 ? "" : decodeURIComponent(parts[index + 1] || "");
  const tab = ["overview", "agents", "hosts", "settings"].includes(parts[index + 2])
    ? parts[index + 2]
    : "overview";
  const create = identifier === "new" && !parts[index + 2];
  return {
    id: create ? "" : identifier,
    tab,
    create,
  };
}
const stamp = (x?: string) => formatTime(x, "Not recorded");
// A terminal needs the sandbox on the host; a warning or a waiting sync does not stop one.
const noTerminal = (host: Host) =>
  host.state === "installed" || (host.state === "configured" && host.installed_at)
    ? ""
    : host.state === "installing"
      ? "An operation is running."
      : host.state === "failed"
        ? "The last operation failed."
        : "Not installed yet.";
const href = (id: string, tab = "overview") =>
  "/sandboxes/" + encodeURIComponent(id) + "/" + tab + "/";
const summary = (hs: Host[]) =>
  hs.length
    ? Object.entries(
        hs.reduce<Record<string, number>>(
          (a, h) => ({ ...a, [h.state]: (a[h.state] || 0) + 1 }),
          {},
        ),
      )
        .map(([s, n]) => n + " " + s)
        .join(" · ")
    : "No hosts";
async function message(r: Response) {
  const x = await r.json().catch(() => ({}));
  return x.error || x.message || "Request failed (" + r.status + ").";
}
export default function SandboxesPage() {
  const path = useSyncExternalStore(
    subscribeLocation,
    () => window.location.pathname,
    () => "/sandboxes/",
  );
  const route = parseRoute(path);
  // The host whose card is open on the Hosts tab, and which of its tabs.
  const search = useSyncExternalStore(
    subscribeLocation,
    () => window.location.search,
    () => "",
  );
  const query = new URLSearchParams(search);
  const openHost = query.get("host") ?? "";
  const view = query.get("view") === "ssh" ? "ssh" : "details";
  // The Sandboxes page's own two views; a sandbox's pages do not have them.
  const onList = !route.id && !route.create;
  const topology = onList && query.get("view") === "topology";
  // The host whose SSH button was last pressed, which is a request to connect.
  const [asked, setAsked] = useState({ host: "", times: 0 });
  // The host whose SSH tab has been opened, so their terminal stays.
  const [terminalHost, setTerminalHost] = useState("");
  const [live, setLive] = useState(false);
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const left = useRef(false);
  const [loadError, setLoadError] = useState("");
  const [reload, setReload] = useState(0);
  const [items, setItems] = useState<Sandbox[]>([]),
    [selected, setSelected] = useState<Sandbox | null>(null),
    [form, setForm] = useState<Form>(blank),
    [defaultMax, setDefaultMax] = useState<number | null>(null),
    [hosts, setHosts] = useState<
      {
        name: string;
        display_name?: string;
        address?: string;
        readiness?: string;
      }[]
    >([]),
    [picker, setPicker] = useState(false),
    [operations, setOperations] = useState<Operation[]>([]),
    [announced, setAnnounced] = useState<{ id: string; text: string } | null>(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [remove, setRemove] = useState<Removal | null>(null),
    [removeError, setRemoveError] = useState("");
  const [editor, setEditor] = useState<"rename" | "count" | "metadata" | null>(
    null,
  );
  const [editorValue, setEditorValue] = useState("");
  const [metadata, setMetadata] = useState<{ description: string; labels: LabelRow[] }>({ description: "", labels: [] });
  // Left by the pages a deletion returns from.
  const deletedAgent = useFlash("clawrium.agent-deleted");
  const deleted = useFlash(deletedKey);
  const [editorError, setEditorError] = useState("");
  const [confirmKeys, setConfirmKeys] = useState(false);
  const [agentTypes, setAgentTypes] = useState<AgentType[]>([]);
  const [agentRemoval, setAgentRemoval] = useState<Agent | null>(null);
  useEffect(() => {
    if (route.tab !== "agents") return;
    call<{ agent_types: AgentType[] }>("/api/agent-types")
      .then((body) => setAgentTypes(body.agent_types))
      .catch((cause) => setError(reason(cause)));
  }, [route.tab]);
  // The confirmation names the hosts, so it starts from the agent as it is now.
  const openAgentRemoval = useCallback(async (identifier: string) => {
    setError("");
    setNotice("");
    try {
      setAgentRemoval((await call<{ agent: Agent }>("/api/agents/" + encodeURIComponent(identifier))).agent);
    } catch (cause) {
      setError(reason(cause));
    }
  }, []);
  const agentRowColumns = useMemo<ColumnDef<SandboxAgent>[]>(
    () => [
      ...agentColumns,
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <Button trackingId="sandboxes.agents.delete" size="sm" variant="outline" className="text-destructive!" aria-label={`Delete ${printable(row.original.name)}`} onClick={() => void openAgentRemoval(row.original.identifier)}>
            Delete
          </Button>
        ),
      },
    ],
    [openAgentRemoval],
  );
  useEffect(() => {
    const controller = new AbortController();
    const options = {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    } as const;
    let timer: number;
    async function read() {
      // The topology reads its own records.
      if (topology) return;
      try {
        if (route.create) {
          const response = await fetch("/api/settings", options);
          if (!response.ok)
            throw Error("Unable to load the default max install count.");
          const settings = await response.json();
          if (!controller.signal.aborted)
            setDefaultMax(settings.default_max_install_count);
        } else if (route.id) {
          const endpoint = "/api/sandboxes/" + encodeURIComponent(route.id);
          const response = await fetch(endpoint, options);
          if (response.status === 404) {
            if (!controller.signal.aborted) {
              setSelected(null);
              setOperations([]);
            }
            throw Error(notFound);
          }
          if (!response.ok)
            throw Error("Unable to load sandbox details. Please retry.");
          const { sandbox } = await response.json();
          if (!controller.signal.aborted) setSelected(sandbox);
          if (route.tab === "hosts") {
            const logs = await fetch(endpoint + "/logs", options);
            if (!logs.ok)
              throw Error("Unable to load operation logs. Please retry.");
            const history = await logs.json();
            if (!controller.signal.aborted) setOperations(history.operations);
          }
        } else {
          const response = await fetch("/api/sandboxes", options);
          if (!response.ok)
            throw Error("Unable to load sandboxes. Please retry.");
          const result = await response.json();
          if (!controller.signal.aborted) setItems(result.sandboxes);
        }
        if (!controller.signal.aborted) setLoadError("");
      } catch (cause) {
        if (!controller.signal.aborted)
          setLoadError(
            cause instanceof Error
              ? cause.message
              : "Unable to load sandboxes. Please retry.",
          );
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
          timer = window.setTimeout(read, 1000);
        }
      }
    }
    void read();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [route.create, route.id, route.tab, topology, reload]);
  const go = (x: string) => location.assign(x);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    const n = form.maximum.trim();
    if (n && (!Number.isInteger(+n) || +n < 1)) {
      setError("Max install count must be a whole number of 1 or more.");
      return;
    }
    let labels = {};
    try {
      labels = fromRows(form.labels);
    } catch (cause) {
      setError(reason(cause));
      return;
    }
    setBusy(true);
    try {
      const r = await fetch("/api/sandboxes", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name,
          description: form.description,
          labels,
          ...(n ? { max_install_count: +n } : {}),
        }),
      });
      if (!r.ok) throw Error(await message(r));
      const s = (await r.json()).sandbox;
      go(href(s.identifier));
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to save sandbox.");
    } finally {
      setBusy(false);
    }
  };
  // Replaced, not pushed: Back then leaves the page, which asks first.
  const show = useCallback((host: string, tab: "details" | "ssh") => {
    const next = host ? `?host=${encodeURIComponent(host)}&view=${tab}` : "";
    window.history.replaceState(null, "", window.location.pathname + next);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, []);
  useEffect(() => {
    if (!live) return;
    left.current = false;
    const unload = (event: BeforeUnloadEvent) => {
      if (!left.current) event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.dataset.stays !== undefined || event.button || event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaving({
        go: () => {
          left.current = true;
          location.assign(link.href);
        },
      });
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [live]);
  const run = useCallback(
    async (kind: "install" | "sync" | "uninstall", host: string) => {
      if (!selected) return false;
      setError("");
      setBusy(true);
      try {
        const r = await fetch(
          "/api/sandboxes/" +
            encodeURIComponent(selected.identifier) +
            "/" +
            kind,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ host }),
          },
        );
        if (!r.ok) throw Error(await message(r));
        const op = (await r.json()).operation;
        setOperations((current) => [
          op,
          ...current.filter((item) => item.id !== op.id),
        ]);
        // An open terminal on another host keeps its card.
        if (!live || terminalHost === host) {
          show(host, "details");
        }
        setAnnounced({ id: op.id, text: kind[0].toUpperCase() + kind.slice(1) + " started." });
        if (kind === "uninstall") setRemove(null);
        return true;
      } catch (x) {
        const reason =
          x instanceof Error ? x.message : "Unable to " + kind + " sandbox.";
        if (kind === "uninstall") setRemoveError(reason);
        else setError(reason);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [selected, live, terminalHost, show],
  );
  const openCard = useCallback(
    (host: string, tab: "details" | "ssh") => {
      const open = () => {
        if (host !== terminalHost) setAsked((a) => ({ host: "", times: a.times }));
        // Pressing SSH again on a connected host only shows it.
        if (tab === "ssh" && !(live && terminalHost === host)) setAsked((a) => ({ host, times: a.times + 1 }));
        setTerminalHost(tab === "ssh" ? host : (current) => (current === host ? current : ""));
        show(host, tab);
      };
      if (live && terminalHost !== host) setLeaving({ go: open });
      else open();
    },
    [live, terminalHost, show],
  );
  const closeCard = useCallback(() => {
    const close = () => {
      setTerminalHost("");
      setAsked((a) => ({ host: "", times: a.times }));
      show("", "details");
    };
    if (live) setLeaving({ go: close });
    else close();
  }, [live, show]);
  const openPicker = async () => {
    setError("");
    try {
      const r = await fetch("/api/hosts", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!r.ok) throw Error(await message(r));
      setHosts((await r.json()).hosts || []);
      setPicker(true);
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to find ready hosts.");
    }
  };
  const keys = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(selected.identifier),
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ replace_keys: true }),
        },
      );
      if (!r.ok) throw Error(await message(r));
      setSelected((await r.json()).sandbox);
      setNotice("Sandbox keys rotated.");
      setConfirmKeys(false);
    } catch (x) {
      setError(x instanceof Error ? x.message : "Unable to rotate keys.");
    } finally {
      setBusy(false);
    }
  };
  const openEditor = (kind: "rename" | "count" | "metadata") => {
    if (!selected) return;
    setEditorError("");
    setEditor(kind);
    setEditorValue(
      kind === "rename" ? selected.name : String(selected.max_install_count),
    );
    setMetadata({
      description: selected.description,
      labels: toRows(selected.labels),
    });
  };
  const saveEditor = async () => {
    if (!selected || !editor) return;
    setEditorError("");
    let labels = selected.labels;
    if (
      editor === "count" &&
      (!Number.isInteger(Number(editorValue)) || Number(editorValue) < 1)
    ) {
      setEditorError("Enter a whole number of 1 or more.");
      return;
    }
    if (editor === "count" && Number(editorValue) < selected.hosts.length) {
      setEditorError(
        "The sandbox is on " +
          selected.hosts.length +
          " hosts. Uninstall it from some first.",
      );
      return;
    }
    if (editor === "metadata") {
      try {
        labels = fromRows(metadata.labels);
      } catch (cause) {
        setEditorError(reason(cause));
        return;
      }
    }
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(selected.identifier),
        {
          method: "PUT",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: editor === "rename" ? editorValue.trim() : selected.name,
            description:
              editor === "metadata"
                ? metadata.description
                : selected.description,
            labels,
            max_install_count:
              editor === "count"
                ? Number(editorValue)
                : selected.max_install_count,
          }),
        },
      );
      if (!r.ok) throw Error(await message(r));
      setSelected((await r.json()).sandbox);
      setNotice(
        editor === "rename"
          ? "Sandbox name updated."
          : editor === "count"
            ? "Max install count updated."
            : "Description and labels updated.",
      );
      setEditor(null);
    } catch (x) {
      setEditorError(
        x instanceof Error ? x.message : "Unable to save sandbox.",
      );
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!remove) return;
    setRemoveError("");
    if (remove.kind === "uninstall") {
      await run("uninstall", remove.host.name);
      return;
    }
    if (remove.kind !== "delete") return;
    setBusy(true);
    try {
      const r = await fetch(
        "/api/sandboxes/" + encodeURIComponent(remove.identifier),
        {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            confirm_name: remove.name,
            hosts: remove.hosts,
            agents: remove.agents,
          }),
        },
      );
      if (!r.ok) {
        const reason = await message(r);
        if (r.status === 409) {
          const latest = await fetch(
            "/api/sandboxes/" + encodeURIComponent(remove.identifier),
            { credentials: "same-origin", cache: "no-store" },
          );
          if (latest.ok) {
            const sandbox = (await latest.json()).sandbox as Sandbox;
            setSelected(sandbox);
            setRemove({
              kind: "delete",
              identifier: sandbox.identifier,
              name: sandbox.name,
              hosts: sandbox.hosts.map((host) => host.name).sort(),
              agents: (sandbox.agents ?? []).map((agent) => agent.name),
            });
          }
        }
        throw Error(reason);
      }
      const result = await r.json();
      if (result.deleted !== true || result.name !== remove.name)
        throw Error("The server did not confirm sandbox deletion.");
      window.sessionStorage.setItem(deletedKey, remove.name);
      go("/sandboxes/");
    } catch (x) {
      setRemoveError(
        x instanceof Error ? x.message : "Unable to delete sandbox.",
      );
    } finally {
      setBusy(false);
    }
  };
  const cols = useMemo<ColumnDef<Sandbox>[]>(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }) => (
          <a className="ds-link" href={href(row.original.identifier)}>{printable(row.original.name)}</a>
        ),
      },
      { accessorKey: "identifier", header: "Identifier", cell: ({ row }) => <CodeText>{row.original.identifier}</CodeText> },
      {
        id: "configuration",
        header: "Configuration",
        accessorFn: (r) => configuration(r).label,
        // The least configured first, the complete ones last.
        sortingFn: (a, b) => configuration(a.original).done - configuration(b.original).done,
        cell: ({ row }) => {
          const state = configuration(row.original);
          return <StatusChip trackingId="sandboxes.status.configuration" status={state.status} label={state.label} />;
        },
      },
      {
        id: "agents",
        header: "Agents",
        accessorFn: (r) => (r.agents ?? []).map((agent) => printable(agent.name)).join(", ") || "none",
      },
      {
        id: "hosts",
        header: "Hosts",
        accessorFn: (r) => summary(r.hosts),
        cell: ({ row }) => summary(row.original.hosts),
      },
      { accessorKey: "max_install_count", header: "Max install count" },
      {
        accessorKey: "created_at",
        header: "Created",
        cell: ({ row }) => stamp(row.original.created_at),
      },
    ],
    [],
  );
  const hostCols = useMemo<ColumnDef<Host>[]>(
    () => [
      {
        id: "host",
        header: "Host",
        accessorFn: (h) => h.display_name || h.name,
        cell: ({ row }) => (
          <a className="ds-link" href={`/hosts/${encodeURIComponent(row.original.name)}/overview/`}>
            {row.original.display_name || row.original.name}
          </a>
        ),
      },
      {
        accessorKey: "address",
        header: "Address",
        cell: ({ row }) =>
          row.original.address ? (
            <span className="inline-block max-w-[28ch] truncate align-bottom" title={row.original.address}>
              <CodeText>{row.original.address}</CodeText>
            </span>
          ) : (
            "Not recorded"
          ),
      },
      {
        accessorKey: "installed_at",
        header: "Last applied",
        cell: ({ row }) => stamp(row.original.installed_at),
      },
      {
        accessorKey: "state",
        header: "Status",
        cell: ({ row }) => (
          <StatusChip
            trackingId="sandboxes.status.host"
            status={chip(row.original)}
            label={row.original.warning ? row.original.state + " · warning" : row.original.state}
          />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <div className="grid gap-1">
          <div className="flex flex-wrap gap-2">
            <Button
              trackingId="sandboxes.host.sync"
              size="sm"
              variant="outline"
              disabled={busy}
              aria-label={`Sync on ${row.original.display_name || row.original.name}`}
              onClick={() => void run("sync", row.original.name)}
            >
              Sync
            </Button>
              <Button
                trackingId="sandboxes.host.ssh"
                size="sm"
                variant="outline"
                disabled={Boolean(noTerminal(row.original))}
                aria-label={`SSH to ${row.original.display_name || row.original.name}`}
                onClick={() => openCard(row.original.name, "ssh")}
              >
                SSH
              </Button>
            {row.original.state === "failed" && (
              <Button
                trackingId="sandboxes.host.reinstall"
                size="sm"
                variant="outline"
                disabled={busy}
                aria-label={`Reinstall on ${row.original.display_name || row.original.name}`}
              onClick={() => void run("install", row.original.name)}
              >
                Reinstall
              </Button>
            )}
            <Button
              trackingId="sandboxes.host.uninstall"
              size="sm"
              variant="outline"
              className="text-destructive!"
              disabled={busy}
              aria-label={`Uninstall from ${row.original.display_name || row.original.name}`}
              onClick={() =>
                setRemove({ kind: "uninstall", host: row.original })
              }
            >
              Uninstall
            </Button>
            <Button
              trackingId="sandboxes.host.details"
              size="sm"
              variant="ghost"
              aria-label={`${openHost === row.original.name ? "Hide" : "View"} details of ${row.original.display_name || row.original.name}`}
              onClick={() => (openHost === row.original.name ? closeCard() : openCard(row.original.name, "details"))}
            >
              {openHost === row.original.name ? "Hide details" : "View details"}
            </Button>
          </div>
          {noTerminal(row.original) && <span className="text-xs text-muted-foreground">No SSH: {noTerminal(row.original).toLowerCase()}</span>}
          </div>
        ),
      },
    ],
    [busy, run, openCard, closeCard, openHost],
  );
  const announcing = announced && (operations.find((item) => item.id === announced.id)?.status ?? "running") === "running";
  const messages = (
    <>
      {announcing && (
        <Callout trackingId="sandboxes.callout.started" tone="info" title={announced.text} role="status" />
      )}
      {deletedAgent && <Callout trackingId="sandboxes.callout.agent-deleted" tone="success" title={`Deleted agent ${printable(deletedAgent)}.`} role="status" />}
      {notice && (
        <Callout
          trackingId="sandboxes.callout.notice"
          tone="success"
          title={notice}
          role="status"
        />
      )}
      {error && !picker && !confirmKeys && (
        <Callout
          trackingId="sandboxes.callout.error"
          tone="danger"
          title={error}
          role="alert"
        />
      )}
    </>
  );
  const atLimit = Boolean(
    selected && selected.hosts.length >= selected.max_install_count,
  );
  const available = (atLimit ? [] : hosts).filter(
    (h) =>
      h.readiness === "ready" &&
      h.name &&
      !selected?.hosts.some((x) => x.name === h.name),
  );
  const state = selected && configuration(selected);
  const header = selected && state && (
    <div className="text-muted-foreground" data-i7n-name="sandboxes.detail.summary">
      <CodeText>{selected.identifier}</CodeText> · {summary(selected.hosts)} ·{" "}
      <StatusChip trackingId="sandboxes.status.summary" status={state.status} label={state.label} />
    </div>
  );
  const pickerDialog = selected && (
    <PickerDialog
      open={picker}
      onOpenChange={setPicker}
      title={`Install ${printable(selected.name)} on a host`}
      searchPlaceholder="Search hosts by name or address…"
      description={
        atLimit
          ? "Max install count reached: " +
            selected.hosts.length +
            " of " +
            selected.max_install_count +
            "."
          : "Installing creates the sandbox's user on the host, installs its agents and tests each agent's model."
      }
      items={available.map((h) => ({
        id: h.name,
        label: h.display_name || h.name,
        detail: [h.address, h.readiness].filter(Boolean).join(" · "),
      }))}
      onPick={async (id) => {
        if (await run("install", id)) setPicker(false);
      }}
      confirmLabel="Install"
      emptyMessage={
        atLimit
          ? "Max install count reached: " +
            selected.hosts.length +
            " of " +
            selected.max_install_count +
            "."
          : "No ready hosts are available for this sandbox."
      }
      pending={busy}
      error={error}
      trackingId="sandboxes.install.picker"
    />
  );
  const createPage = (
    <>
      {messages}
      <CreateLayout
        current={0}
        steps={[
          "Create the sandbox. It gets its own SSH key.",
          "Create an agent in it and add a provider.",
          "Install it on a host. Sync after later changes.",
        ]}
      >
      <Card trackingId="sandboxes.card.create" className="p-4">
        <form className="grid gap-4" onSubmit={(e) => void submit(e)}>
          <Field trackingId="sandboxes.field.name" label="Name" htmlFor="sandbox-name" hint="Unique name for this sandbox.">
            <Input id="sandbox-name" trackingId="sandboxes.name.input" placeholder="build-tools" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </Field>
          <Field
            trackingId="sandboxes.field.maximum"
            label="Max install count"
            htmlFor="sandbox-max"
            hint={`Maximum number of hosts. Leave empty for the default${defaultMax === null ? "" : `, ${defaultMax}`}.`}
          >
            <Input id="sandbox-max" trackingId="sandboxes.maximum.input" type="number" min="1" placeholder={defaultMax === null ? undefined : String(defaultMax)} value={form.maximum} onChange={(e) => setForm({ ...form, maximum: e.target.value })} />
          </Field>
          <Field trackingId="sandboxes.field.description" label="Description (optional)" htmlFor="sandbox-description" hint="Purpose of this sandbox.">
            <Textarea id="sandbox-description" trackingId="sandboxes.description.input" placeholder="Tools for code review" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
          <DividedDialogFooter trackingId="sandboxes.create.footer">
            <Button trackingId="sandboxes.create.cancel" type="button" variant="ghost" onClick={() => go("/sandboxes/")}>
              Cancel
            </Button>
            <Button trackingId="sandboxes.create.button" type="submit" variant="primary" disabled={busy || !form.name.trim()}>
              {busy ? "Creating…" : "Create sandbox"}
            </Button>
          </DividedDialogFooter>
        </form>
      </Card>
      </CreateLayout>
    </>
  );
  const overview = selected && state && (
    <SideLayout
      side={
        <Card trackingId="sandboxes.card.configuration" className="grid grid-cols-1 content-start gap-3 bg-secondary! p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Eyebrow trackingId="sandboxes.eyebrow.configuration" role="heading" aria-level={2}>Sandbox configuration</Eyebrow>
            <StatusChip trackingId="sandboxes.status.panel" status={state.status} label={state.label} />
          </div>
          <Checklist trackingId="sandboxes.checklist.configuration">
            {state.items.map((item) => (
              <ChecklistItem
                key={item.name}
                title={item.name}
                detail={<span className="wrap-anywhere">{item.detail}</span>}
                done={item.done}
                action={
                  item.action && (
                    <Button
                      trackingId="sandboxes.configuration.action"
                      size="sm"
                      variant="outline"
                      aria-label={item.action.accessibleName}
                      onClick={() => go(item.action!.href)}
                    >
                      {item.action.label}
                    </Button>
                  )
                }
              />
            ))}
          </Checklist>
        </Card>
      }
    >
      <Card trackingId="sandboxes.card.overview" className="grid h-full content-start gap-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="grid min-w-0 gap-1">
            <h2 className="wrap-anywhere font-bold">{printable(selected.name)}</h2>
            {selected.description ? (
              <p className="break-words text-sm">{selected.description}</p>
            ) : (
              <p className="text-sm italic text-muted-foreground">No description yet.</p>
            )}
          </div>
          <Button
            trackingId="sandboxes.description.edit"
            size="sm"
            variant="ghost"
            icon={<PendingIcon name="pencil" size={12} trackingId="sandboxes.icon.edit-description" />}
            onClick={() => openEditor("metadata")}
          >
            Edit description
          </Button>
        </div>
        <div className="border-t border-border pt-4">
          <KeyValueList trackingId="sandboxes.key-value-list.details">
            <KeyValueItem label="Identifier">
              <span>
                <CodeText>{selected.identifier}</CodeText> <span className="text-muted-foreground">cannot change</span>
              </span>
            </KeyValueItem>
            <KeyValueItem label="User on hosts"><CodeText>{selected.user}</CodeText></KeyValueItem>
            <KeyValueItem label="Agents">
              <a className="ds-link" href={href(selected.identifier, "agents")}>
                {`${selected.agents?.length ?? 0} ${selected.agents?.length === 1 ? "agent" : "agents"}`}
              </a>
            </KeyValueItem>
            <KeyValueItem label="Hosts">
              <a className="ds-link" href={href(selected.identifier, "hosts")}>
                {`${selected.hosts.length} ${selected.hosts.length === 1 ? "host" : "hosts"}`}
              </a>
            </KeyValueItem>
            <KeyValueItem label="Max install count">{selected.max_install_count}</KeyValueItem>
            <KeyValueItem label="Created">{stamp(selected.created_at)}</KeyValueItem>
            <KeyValueItem label="SSH key">
              <span className="wrap-anywhere">
                <CodeText>{selected.key_fingerprint}</CodeText> generated {stamp(selected.key_generated_at)}
              </span>
            </KeyValueItem>
          </KeyValueList>
        </div>
      </Card>
    </SideLayout>
  );
  const waiting = selected?.hosts.filter((host) => host.state === "configured") ?? [];
  // A sandbox holds at most one agent of each type.
  const full = agentTypes.length > 0 && agentTypes.every((kind) => selected?.agents?.some((agent) => agent.type === kind.type));
  const agentsPage = selected && (
    <>
      {waiting.length > 0 && (
        <p role="status">
          Changes are not yet on {waiting.length === 1 ? "1 host" : `${waiting.length} hosts`}. Sync from the{" "}
          <a className="ds-link" href={href(selected.identifier, "hosts")}>Hosts tab</a>.
        </p>
      )}
      <DataTable
        trackingId="sandboxes.agents.table"
        density="compact"
        title="Agents"
        data={selected.agents ?? []}
        columns={agentRowColumns}
        searchPlaceholder="Search agents…"
        emptyMessage="No agents in this sandbox."
        itemLabel={{ one: "agent", other: "agents" }}
        headerActions={
          <span className="flex flex-wrap items-center justify-end gap-2">
            {full && (
              <span className="text-sm text-muted-foreground sm:whitespace-nowrap">
                This sandbox already has {listed(agentTypes.map((kind) => `a ${kind.label}`))} agent.
              </span>
            )}
          <Button
            trackingId="sandboxes.agents.add"
            variant="primary"
            size="sm"
            disabled={full || !agentTypes.length}
            onClick={() => go("/agents/new/?sandbox=" + encodeURIComponent(selected.identifier))}
          >
            Create agent
          </Button>
          </span>
        }
      />
    </>
  );
  // The card opens when someone asks for it; its log is the latest change.
  const changes = operations.filter((operation) => operation.type !== "terminal");
  const cardHost = openHost;
  const detailHost = selected?.hosts.find((host) => host.name === cardHost);
  const detail = changes.find((operation) => operation.host === detailHost?.name);
  // A reload or a link to the SSH tab shows it without connecting.
  const terminalShown = Boolean(detailHost) && (view === "ssh" || terminalHost === detailHost?.name);
  const cardTab = (tab: "details" | "ssh") => (event: ReactMouseEvent) => {
    event.preventDefault();
    // Once opened, the terminal stays while Details is shown.
    if (detailHost && (tab === "ssh" || view === "ssh")) setTerminalHost(detailHost.name);
    show(detailHost?.name ?? "", tab);
  };
  const hostsPage = selected ? (
    <>
      <DataTable
        trackingId="sandboxes.hosts.table"
        title="Hosts"
        data={selected.hosts}
        columns={hostCols}
        searchPlaceholder="Search hosts…"
        emptyMessage="Not installed on any host yet."
        itemLabel={{ one: "host", other: "hosts" }}
        headerActions={
          <Button
            trackingId="sandboxes.hosts.install"
            variant="primary"
            size="sm"
            onClick={() => void openPicker()}
          >
            Install on host
          </Button>
        }
      />
      {detailHost && (
        <Card trackingId="sandboxes.card.host-details" className="grid gap-4 p-4" data-operation-id={detail?.id} aria-label={(detailHost.display_name || detailHost.name) + " details"}>
          <div className="flex items-center justify-between gap-3">
            <h2 className="min-w-0 break-words font-bold">
              {printable(selected.name)} on {detailHost.display_name || detailHost.name}
            </h2>
            <Button trackingId="sandboxes.host.close" size="sm" variant="ghost" onClick={closeCard}>
              Close
            </Button>
          </div>
          <TabNav trackingId="sandboxes.tab-nav.host">
            <TabNavItem
              data-stays=""
              href={`?host=${encodeURIComponent(detailHost.name)}&view=details`}
              active={view === "details"}
              trackingId="sandboxes.tab.host-details"
              onClick={cardTab("details")}
            >
              Details
            </TabNavItem>
            <TabNavItem
              data-stays=""
              href={`?host=${encodeURIComponent(detailHost.name)}&view=ssh`}
              active={view === "ssh"}
              trackingId="sandboxes.tab.host-ssh"
              onClick={cardTab("ssh")}
            >
              SSH
            </TabNavItem>
          </TabNav>
          {terminalShown && (
            <div hidden={view !== "ssh"}>
              {noTerminal(detailHost) && !live ? (
                <p className="text-muted-foreground">No terminal: {noTerminal(detailHost).toLowerCase()}</p>
              ) : (
                <SshSession
                  key={`${detailHost.name}:${asked.host === detailHost.name ? asked.times : 0}`}
                  sandbox={selected.identifier}
                  host={detailHost.name}
                  title={`${selected.user} on ${detailHost.display_name || detailHost.name}`}
                  connect={asked.host === detailHost.name}
                  onLive={setLive}
                />
              )}
            </div>
          )}
          <div hidden={view !== "details"} className="grid gap-4">
          <KeyValueList trackingId="sandboxes.key-value-list.host">
            <KeyValueItem label="Host">
              <a className="ds-link" href={`/hosts/${encodeURIComponent(detailHost.name)}/overview/`}>{detailHost.display_name || detailHost.name}</a>
            </KeyValueItem>
            <KeyValueItem label="User"><CodeText>{selected.user}</CodeText></KeyValueItem>
            <KeyValueItem label="Agents">
              {selected.agents?.length ? (
                <span className="flex flex-wrap gap-2">
                  {selected.agents.map((agent) => (
                    <AgentLink key={agent.identifier} agent={agent} />
                  ))}
                </span>
              ) : (
                "None"
              )}
            </KeyValueItem>
            <KeyValueItem label="State">
              <span className="flex flex-wrap items-center gap-x-2">
                <StatusChip trackingId="sandboxes.status.host-detail" status={chip(detailHost)} label={detailHost.warning ? detailHost.state + " · warning" : detailHost.state} />
                <span className="text-muted-foreground">
                  {detailHost.warning ? "Installed, but a model request was not answered." : meaning[detailHost.state]}
                </span>
              </span>
            </KeyValueItem>
            {detailHost.warning && <KeyValueItem label="Warning">{detailHost.warning}</KeyValueItem>}
            <KeyValueItem label="Key on this host">
              {detailHost.installed_at && detailHost.key_fingerprint ? <CodeText>{detailHost.key_fingerprint}</CodeText> : "Not applied yet"}
            </KeyValueItem>
            <KeyValueItem label="Sandbox's current key"><CodeText>{selected.key_fingerprint}</CodeText></KeyValueItem>
            <KeyValueItem label="Last applied">{stamp(detailHost.installed_at)}</KeyValueItem>
            <KeyValueItem label="Last error">
              {!detailHost.reason || detailHost.state !== "failed"
                ? "None"
                : detail?.entries?.some((entry) => entry.result === "failed")
                  ? "Shown under the failed step in the log."
                  : detailHost.reason}
            </KeyValueItem>
          </KeyValueList>
          {detail && <StepLog title={detail.type + " operation log"} entries={detail.entries} />}
          </div>
        </Card>
      )}
    </>
  ) : null;
  const settingsPage = selected && (
    <>
      <ActionList trackingId="sandboxes.settings.actions" title="Actions">
        <ActionRow
          title="Name"
          description={
            <>
              Currently <CodeText>{printable(selected.name)}</CodeText>. The identifier does not change.
            </>
          }
          action={
            <Button
              size="sm"
              trackingId="sandboxes.settings.edit"
              variant="outline"
              aria-label="Edit name"
              onClick={() => openEditor("rename")}
            >
              Edit
            </Button>
          }
        />
        <ActionRow
          title="Max install count"
          description={
            <>
              Currently <CodeText>{selected.max_install_count}</CodeText>. Installed on {selected.hosts.length === 1 ? "1 host" : `${selected.hosts.length} hosts`}.
            </>
          }
          action={
            <Button
              size="sm"
              variant="outline"
              trackingId="sandboxes.settings.count"
              aria-label="Edit max install count"
              onClick={() => openEditor("count")}
            >
              Edit
            </Button>
          }
        />
        <ActionRow
          title="SSH keys"
          description={
            <>
              Currently <Fingerprint value={selected.key_fingerprint} />. Hosts need a sync after rotation.
            </>
          }
          action={
            <Button
              size="sm"
              trackingId="sandboxes.settings.keys"
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmKeys(true)}
            >
              Rotate keys
            </Button>
          }
        />
      </ActionList>
      <ActionList
        trackingId="sandboxes.settings.danger"
        title="Danger zone"
        tone="danger"
      >
        <ActionRow
          title="Delete sandbox"
          description="Uninstalls the sandbox from all its hosts and deletes it with its agents."
          action={
            <Button
              size="sm"
              trackingId="sandboxes.button.delete"
              variant="outline"
              className="text-destructive!"
              onClick={() =>
                setRemove({
                  kind: "delete",
                  identifier: selected.identifier,
                  name: selected.name,
                  hosts: selected.hosts.map((host) => host.name).sort(),
                  agents: (selected.agents ?? []).map((agent) => agent.name),
                })
              }
            >
              Delete sandbox
            </Button>
          }
        />
      </ActionList>
    </>
  );
  const listPage = (
    <>
      {deleted && <Callout trackingId="sandboxes.callout.deleted" tone="success" title={`Deleted sandbox ${printable(deleted)}.`} role="status" />}
      <DataTable
        trackingId="sandboxes.list.table"
        density="compact"
        searchPlaceholder="Search by name or identifier…"
        data={items}
        columns={cols}
        onRowClick={(x) => go(href(x.identifier))}
        emptyMessage={
          loading
            ? "Loading sandboxes…"
            : loadError && !items.length
              ? "Unable to load sandboxes."
              : "No sandboxes yet. Create a sandbox to hold agents."
        }
        itemLabel={{ one: "sandbox", other: "sandboxes" }}
        headerActions={
          <Button
            trackingId="sandboxes.list.create"
            variant="primary"
            size="sm"
            icon={<Icon name="plus" size={16} trackingId="sandboxes.icon.create" />}
            onClick={() => go("/sandboxes/new/")}
          >
            Create sandbox
          </Button>
        }
      />
    </>
  );
  return (
    <PreviewShell
      className={styles.shell}
      title="Sandboxes"
      subtitle={
        route.create
          ? "Create sandbox"
          : !route.id
            ? undefined
            : selected
              ? printable(selected.name)
              : loadError
                ? loadError === notFound
                  ? "Not found"
                  : "Unavailable"
                : "Loading…"
      }
      active="/sandboxes"
    >
      {onList && (
        <TabNav trackingId="sandboxes.tab-nav.views">
          <TabNavItem href="/sandboxes/" active={!topology} trackingId="sandboxes.tab.list">
            List
          </TabNavItem>
          <TabNavItem href="/sandboxes/?view=topology" active={topology} trackingId="sandboxes.tab.topology">
            Topology
          </TabNavItem>
        </TabNav>
      )}
      {loadError && (
        <Callout
          trackingId="sandboxes.list.error"
          tone="danger"
          title={loadError}
          role="alert"
          action={
            <Button
              trackingId="sandboxes.list.retry"
              size="sm"
              variant="outline"
              onClick={() => setReload((x) => x + 1)}
            >
              Retry
            </Button>
          }
        />
      )}
      {route.create ? (
        createPage
      ) : route.id && selected ? (
        <>
          <BackLink trackingId="sandboxes.link.all" href="/sandboxes/">All sandboxes</BackLink>
          {header}
          <TabNav trackingId="sandboxes.tab-nav.sections">
            <TabNavItem
              href={href(selected.identifier)}
              active={route.tab === "overview"}
              trackingId="sandboxes.tab.overview"
            >
              Overview
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "agents")}
              active={route.tab === "agents"}
              trackingId="sandboxes.tab.agents"
            >
              Agents ({selected.agents?.length ?? 0})
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "hosts")}
              active={route.tab === "hosts"}
              trackingId="sandboxes.tab.hosts"
            >
              Hosts ({selected.hosts.length})
            </TabNavItem>
            <TabNavItem
              href={href(selected.identifier, "settings")}
              active={route.tab === "settings"}
              trackingId="sandboxes.tab.settings"
            >
              Settings
            </TabNavItem>
          </TabNav>
          {messages}
          {route.tab === "overview"
            ? overview
            : route.tab === "agents"
              ? agentsPage
            : route.tab === "hosts"
              ? hostsPage
              : settingsPage}
          {pickerDialog}
        </>
      ) : route.id ? (
        loading && <p>Loading sandbox…</p>
      ) : topology ? (
        <>
          <StatusLegend
            trackingId="sandboxes.topology.legend"
            items={[
              { tone: "green", label: "Healthy" },
              { tone: "yellow", label: "Degraded" },
              { tone: "red", label: "Offline" },
              { tone: "gray", label: "In setup" },
            ]}
          />
          <Topology />
        </>
      ) : (
        listPage
      )}
      {leaving && (
        <ConfirmDialog
          title="Close the terminal?"
          description="The SSH session is open. Leaving it ends the session and what is running in it."
          confirmLabel="Close terminal"
          onCancel={() => setLeaving(null)}
          onConfirm={() => {
            setLeaving(null);
            leaving.go();
          }}
        />
      )}
      {remove && (selected || remove.kind === "delete") && (
        <ConfirmDialog
          destructive
          onCancel={() => setRemove(null)}
          pending={busy}
          error={removeError}
          title={
            remove.kind === "delete"
              ? "Delete " + printable(remove.name) + "?"
              : "Uninstall " +
                printable(selected?.name || "sandbox") +
                " from " +
                (remove.host.display_name || remove.host.name) +
                "?"
          }
          description={
            remove.kind === "delete"
              ? (remove.hosts.length
                  ? "Uninstalls this sandbox from: " + remove.hosts.join(", ") + "."
                  : "This sandbox has no hosts.") +
                (remove.agents.length
                  ? " Its agents are also deleted: " + printable(remove.agents.join(", ")) + ". Providers are not affected."
                  : "")
              : "Deletes the " +
                (selected?.user || "sandbox") +
                " account and its files from " +
                (remove.host.display_name || remove.host.name) +
                "."
          }
          confirmLabel={
            remove.kind === "delete" ? "Delete sandbox" : "Uninstall"
          }
          onConfirm={() => void confirm()}
        />
      )}
      {agentRemoval && (
        <DeleteAgent
          url={"/api/agents/" + encodeURIComponent(agentRemoval.identifier)}
          shown={agentRemoval}
          onClose={() => setAgentRemoval(null)}
          onDeleted={(name) => {
            setAgentRemoval(null);
            setNotice(`Deleted agent ${printable(name)}.`);
            setReload((count) => count + 1);
          }}
        />
      )}
      {editor && selected && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) setEditor(null);
          }}
        >
          <DialogContent trackingId="sandboxes.settings.editor-dialog">
            <DialogHeader>
              <DialogTitle>
                {editor === "rename"
                  ? "Edit name"
                  : editor === "count"
                    ? "Edit max install count"
                    : "Edit description and labels"}
              </DialogTitle>
              <DialogDescription>
                {editor === "rename"
                  ? "The identifier does not change. No sync is needed."
                  : editor === "count"
                    ? "Enter a whole number of 1 or more."
                    : "Shown in Clawrium only."}
              </DialogDescription>
            </DialogHeader>
            {editor === "metadata" ? (
              <>
                <Field
                  trackingId="sandboxes.editor.description"
                  label="Description"
                  htmlFor="sandbox-editor-description"
                >
                  <Textarea
                    id="sandbox-editor-description"
                    trackingId="sandboxes.textarea.description"
                    value={metadata.description}
                    onChange={(event) =>
                      setMetadata({
                        ...metadata,
                        description: event.target.value,
                      })
                    }
                  />
                </Field>
                <LabelRows initial={metadata.labels} onChange={(labels) => setMetadata({ ...metadata, labels })} />
              </>
            ) : (
              <Field
                trackingId="sandboxes.editor.value"
                label={
                  editor === "rename"
                    ? "Name"
                    : "Max install count (whole number, 1 or more)"
                }
                htmlFor="sandbox-editor-value"
              >
                <Input
                  id="sandbox-editor-value"
                  trackingId="sandboxes.input.setting"
                  type={editor === "count" ? "number" : "text"}
                  min={editor === "count" ? "1" : undefined}
                  value={editorValue}
                  onChange={(event) => setEditorValue(event.target.value)}
                  required
                />
              </Field>
            )}
            {editorError && (
              <Callout
                trackingId="sandboxes.editor.error"
                tone="danger"
                title={editorError}
                role="alert"
              />
            )}
            <DividedDialogFooter trackingId="sandboxes.editor.footer">
              <Button
                trackingId="sandboxes.editor.cancel"
                variant="ghost"
                disabled={busy}
                onClick={() => setEditor(null)}
              >
                Cancel
              </Button>
              <Button
                trackingId="sandboxes.editor.save"
                variant="primary"
                disabled={busy}
                onClick={() => void saveEditor()}
              >
                Save
              </Button>
            </DividedDialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {confirmKeys && selected && (
        <ConfirmDialog
          onCancel={() => setConfirmKeys(false)}
          title={"Rotate the keys of " + printable(selected.name) + "?"}
          description="Each installed host needs a sync to get the new key."
          confirmLabel="Rotate keys"
          pending={busy}
          error={error}
          onConfirm={() => {
            void keys();
          }}
        />
      )}
    </PreviewShell>
  );
}
