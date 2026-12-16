import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TopologyResponse } from "@/lib/types";

const replaceMock = vi.fn();
const searchParamsMap: Record<string, string> = {};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock }),
  useSearchParams: () => ({
    get: (key: string) => searchParamsMap[key] ?? null,
    toString: () =>
      Object.entries(searchParamsMap)
        .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
        .join("&"),
  }),
}));

const topologyState = vi.hoisted(() => ({
  data: undefined as TopologyResponse | undefined,
  isLoading: false,
  refetch: vi.fn(),
}));

vi.mock("@/hooks/use-topology", () => ({
  useTopology: () => topologyState,
}));

const stubHost = {
  alias: "wolf-i", hostname: "wolf-i.example", user: "xclm", has_key: true,
  agent_count: 0, agents: [], os_family: "linux" as const, status: "ready",
  last_seen: null, hardware: null,
  addresses: [
    { address: "192.0.2.10", is_primary: true, label: "lan" },
    { address: "100.64.0.1", is_primary: false, label: "tailscale" },
  ],
};

vi.mock("./host-table", () => ({
  HostTable: ({ onRowClick }: { onRowClick?: (h: unknown) => void }) => (
    <button data-testid="row-wolf-i" onClick={() => onRowClick?.(stubHost)}>wolf-i</button>
  ),
}));

vi.mock("./host-detail-modal", () => ({
  HostDetailModal: ({ host, onClose, onRemoved }: { host: typeof stubHost | null; onClose: () => void; onRemoved: () => void }) =>
    host ? (
      <div role="dialog" aria-label={host.alias}>
        {host.addresses.map((a, i) => <span key={i}>{a.label}:{a.address}</span>)}
        <button onClick={onClose}>Close</button>
        <button onClick={onRemoved}>Removal succeeded</button>
      </div>
    ) : null,
}));

import { HostsView } from "./hosts-view";

const topology: TopologyResponse = {
  control: { label: "Control", description: "clawctl CLI" },
  summary: { total_agents: 0, running: 0, total_hosts: 1 },
  connections: [],
  hosts: [stubHost],
};

describe("HostsView", () => {
  it("row click opens the detail modal and sets ?open= URL param", () => {
    delete searchParamsMap["open"];
    topologyState.data = topology;
    topologyState.isLoading = false;
    replaceMock.mockClear();

    render(<HostsView />);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByTestId("row-wolf-i"));

    expect(screen.getByRole("dialog", { name: "wolf-i" })).toBeInTheDocument();
    expect(replaceMock).toHaveBeenCalledWith("/hosts?open=wolf-i");
  });

  it("deep-link ?open=wolf-i opens the modal once topology finishes loading", async () => {
    searchParamsMap["open"] = "wolf-i";
    topologyState.data = undefined;
    topologyState.isLoading = true;
    replaceMock.mockClear();

    const { rerender } = render(<HostsView />);
    expect(screen.queryByRole("dialog")).toBeNull();

    topologyState.data = topology;
    topologyState.isLoading = false;
    rerender(<HostsView />);

    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "wolf-i" })).toBeInTheDocument()
    );
  });

  it("deep-link with unknown alias does not open the modal", async () => {
    searchParamsMap["open"] = "nonexistent";
    topologyState.data = topology;
    topologyState.isLoading = false;

    render(<HostsView />);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("clears an open modal when navigation points at an unknown host", () => {
    searchParamsMap["open"] = "wolf-i";
    topologyState.data = topology;
    const { rerender } = render(<HostsView />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    searchParamsMap["open"] = "nonexistent";
    rerender(<HostsView />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closing the modal clears ?open= and retains other params", async () => {
    searchParamsMap["open"] = "wolf-i";
    searchParamsMap["tab"] = "overview";
    topologyState.data = topology;
    topologyState.isLoading = false;
    replaceMock.mockClear();

    render(<HostsView />);
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "wolf-i" })).toBeInTheDocument()
    );

    fireEvent.click(screen.getByText("Close"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(replaceMock).toHaveBeenCalledWith("/hosts?tab=overview");
    delete searchParamsMap["tab"];
  });

  it("closes the modal and refreshes inventory after removal", () => {
    delete searchParamsMap["open"];
    topologyState.data = topology;
    topologyState.refetch.mockClear();
    replaceMock.mockClear();
    render(<HostsView />);
    fireEvent.click(screen.getByTestId("row-wolf-i"));
    fireEvent.click(screen.getByText("Removal succeeded"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(replaceMock).toHaveBeenCalledWith("/hosts");
    expect(topologyState.refetch).toHaveBeenCalledOnce();
  });

  it("multi-address host: modal shows both labeled addresses", () => {
    delete searchParamsMap["open"];
    topologyState.data = topology;
    topologyState.isLoading = false;

    render(<HostsView />);
    fireEvent.click(screen.getByTestId("row-wolf-i"));

    expect(screen.getByText("lan:192.0.2.10")).toBeInTheDocument();
    expect(screen.getByText("tailscale:100.64.0.1")).toBeInTheDocument();
  });
});
