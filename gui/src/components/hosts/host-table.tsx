"use client";

import { useMemo } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronRight } from "lucide-react";
import { DataTable, StatusChip } from "@/design-system";
import { OSIcon } from "@/components/ui/os-icon";
import { useTopology } from "@/hooks/use-topology";
import type { TopologyHost } from "@/lib/types";
import { safeDisplayText } from "@/lib/display-text";

function primaryAddress(host: TopologyHost): string {
  const primary = host.addresses.find((address) => address.is_primary);
  return primary?.address ?? host.addresses[0]?.address ?? host.hostname;
}

function formatMemory(mb: number | null | undefined): string {
  if (!mb) return "—";
  const gb = mb / 1024;
  return gb >= 1 ? `${Math.round(gb)} GB` : `${mb} MB`;
}

function formatLastSeen(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  const days = Math.max(0, Math.floor((Date.now() - d.getTime()) / 86_400_000));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  return d.toLocaleDateString();
}

const BASE_COLUMNS: ColumnDef<TopologyHost, unknown>[] = [
  {
    accessorKey: "alias",
    header: "Alias",
    cell: ({ row }) => (
      <span className="flex flex-col leading-tight font-medium text-primary-text">
        <span>{safeDisplayText(row.original.alias || row.original.hostname)}</span>
        {row.original.alias && row.original.alias !== row.original.hostname && (
          <span className="font-mono text-[11px] font-normal text-muted">{safeDisplayText(row.original.hostname)}</span>
        )}
      </span>
    ),
  },
  {
    id: "address",
    accessorFn: primaryAddress,
    header: "Address",
    cell: ({ getValue }) => <span className="font-mono text-xs text-secondary">{safeDisplayText(getValue<string>())}</span>,
  },
  {
    accessorKey: "agent_count",
    header: "Agents",
    cell: ({ getValue }) => {
      const count = getValue<number>();
      return <span className="text-secondary">{count === 1 ? "1 agent" : `${count} agents`}</span>;
    },
  },
  {
    id: "cpu",
    accessorFn: (host) => host.hardware?.cores ?? null,
    header: "CPU",
    cell: ({ getValue }) => {
      const cores = getValue<number | null>();
      return <span className="text-secondary">{cores != null ? `${cores} cores` : "—"}</span>;
    },
  },
  {
    id: "memory",
    accessorFn: (host) => host.hardware?.memtotal_mb ?? null,
    header: "Memory",
    cell: ({ getValue }) => (
      <span className="text-secondary">{formatMemory(getValue<number | null>())}</span>
    ),
  },
  {
    id: "os",
    accessorFn: (host) => host.os_family ?? null,
    header: "OS",
    cell: ({ getValue }) => {
      const os = getValue<string | null>();
      return <OSIcon os={os as "linux" | "darwin" | null | undefined} variant="chip" size={14} />;
    },
  },
  {
    id: "status",
    accessorFn: (host) => host.status ?? "pending",
    header: "Status",
    cell: ({ getValue }) => {
      const s = getValue<string>();
      return (
        <StatusChip
          trackingId="hosts.table.status"
          status={s === "ready" ? "valid" : "pending"}
          label={s === "ready" ? "Ready" : "Pending"}
        />
      );
    },
  },
  {
    id: "last_check",
    accessorFn: (host) => host.last_seen ?? null,
    header: "Last check",
    cell: ({ getValue }) => (
      <span className="text-secondary text-xs">{formatLastSeen(getValue<string | null>())}</span>
    ),
  },
];

interface HostTableProps {
  onRowClick?: (host: TopologyHost) => void;
}

export function HostTable({ onRowClick }: HostTableProps = {}) {
  const { data, isLoading } = useTopology();
  const hosts = data?.hosts ?? [];

  const columns = useMemo<ColumnDef<TopologyHost, unknown>[]>(() => {
    if (!onRowClick) return BASE_COLUMNS;
    return [
      ...BASE_COLUMNS,
      {
        id: "details",
        header: "",
        enableSorting: false,
        cell: ({ row }) => (
          <button
            type="button"
            aria-label={`View details for ${safeDisplayText(row.original.alias || row.original.hostname)}`}
            className="p-1 rounded text-muted hover:text-secondary focus-visible:outline focus-visible:outline-2"
            onClick={(e) => {
              e.stopPropagation();
              onRowClick(row.original);
            }}
          >
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        ),
      },
    ];
  }, [onRowClick]);

  return (
    <DataTable
      trackingId="hosts.page.table-card"
      title="Fleet Hosts"
      columns={columns}
      data={hosts}
      getRowId={(host) => host.hostname}
      isLoading={isLoading}
      loadingMessage="Loading hosts..."
      emptyMessage="No hosts registered yet"
      searchPlaceholder="Search hosts..."
      itemLabel="host"
      enablePagination={false}
      onRowClick={onRowClick}
    />
  );
}
