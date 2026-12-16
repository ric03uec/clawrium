import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TopologyResponse, TopologyHost } from "@/lib/types";

const state = vi.hoisted(() => ({
  data: undefined as TopologyResponse | undefined,
  isLoading: false,
}));

vi.mock("@/hooks/use-topology", () => ({
  useTopology: () => state,
}));

import { HostTable } from "./host-table";

const topology: TopologyResponse = {
  control: { label: "Control", description: "clawctl CLI" },
  summary: { total_agents: 2, running: 1, total_hosts: 2 },
  connections: [],
  hosts: [
    {
      hostname: "wolf-i.example",
      alias: "wolf-i",
      user: "xclm",
      addresses: [{ address: "192.0.2.10", is_primary: true, label: "lan" }],
      has_key: true,
      agent_count: 2,
      agents: [],
      os_family: "linux",
      status: "ready",
      last_seen: new Date(Date.now() - 86_400_000).toISOString(),
      hardware: {
        architecture: "x86_64",
        cores: 16,
        memtotal_mb: 32768,
        gpu: { present: false, vendor: null },
        product_name: null,
        system_vendor: null,
      },
    },
    {
      hostname: "studio.example",
      alias: "Studio Mac",
      user: "admin",
      addresses: [],
      has_key: false,
      agent_count: 0,
      agents: [],
      os_family: "darwin",
      status: "pending",
      last_seen: null,
      hardware: null,
    },
  ],
};

describe("HostTable", () => {
  it("renders loading and empty states through DataTable", () => {
    state.data = undefined;
    state.isLoading = true;
    const { rerender } = render(<HostTable />);
    expect(screen.getByRole("cell", { name: "Loading hosts..." })).toBeInTheDocument();

    state.isLoading = false;
    rerender(<HostTable />);
    expect(screen.getByRole("cell", { name: "No hosts registered yet" })).toBeInTheDocument();
  });

  it("renders all required inventory columns", () => {
    state.data = topology;
    state.isLoading = false;
    render(<HostTable />);

    for (const heading of ["Alias", "Address", "Agents", "CPU", "Memory", "OS", "Status", "Last check"]) {
      expect(screen.getByRole("columnheader", { name: new RegExp(heading, "i") })).toBeInTheDocument();
    }
  });

  it("renders wolf-i row with hardware, status, and last-check data", () => {
    state.data = topology;
    state.isLoading = false;
    render(<HostTable />);

    const wolf = screen.getByRole("row", { name: /wolf-i.*192\.0\.2\.10/ });
    expect(wolf).toHaveAttribute("data-row-id", "wolf-i.example");
    expect(within(wolf).getByText("2 agents")).toBeInTheDocument();
    expect(within(wolf).getByText("16 cores")).toBeInTheDocument();
    expect(within(wolf).getByText("32 GB")).toBeInTheDocument();
    expect(within(wolf).getByLabelText("Linux")).toBeInTheDocument();
    expect(within(wolf).getByText("Ready")).toHaveAttribute("data-status", "valid");
    expect(within(wolf).getByText("yesterday")).toBeInTheDocument();
  });

  it("renders Studio Mac row with pending status and no hardware", () => {
    state.data = topology;
    state.isLoading = false;
    render(<HostTable />);

    const studio = screen.getByRole("row", { name: /Studio Mac.*studio\.example/ });
    expect(within(studio).getByText("Pending")).toHaveAttribute("data-status", "pending");
    expect(within(studio).getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(within(studio).getByLabelText("macOS")).toBeInTheDocument();
    expect(screen.getByText("2 hosts")).toBeInTheDocument();
  });

  it("forwards onRowClick to the details button and passes the correct host", () => {
    state.data = topology;
    state.isLoading = false;
    const onRowClick = vi.fn();
    render(<HostTable onRowClick={onRowClick} />);

    const wolfRow = screen.getByRole("row", { name: /wolf-i.*192\.0\.2\.10/ });
    const detailsButton = within(wolfRow).getByRole("button", {
      name: /View details for wolf-i/,
    });
    fireEvent.click(detailsButton);
    expect(onRowClick).toHaveBeenCalledOnce();
    expect((onRowClick.mock.calls[0][0] as TopologyHost).hostname).toBe("wolf-i.example");
  });

  it("omits the details column when onRowClick is not provided", () => {
    state.data = topology;
    state.isLoading = false;
    render(<HostTable />);
    expect(
      screen.queryByRole("button", { name: /View details for/ })
    ).not.toBeInTheDocument();
  });
});
