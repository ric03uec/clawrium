import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TopologyResponse } from "@/lib/types";

vi.mock("@/components/ui/modal", () => ({
  Modal: ({ open, children, footer, title }: { open: boolean; children: React.ReactNode; footer: React.ReactNode; title: string }) =>
    open ? <div role="dialog" aria-label={title}>{children}{footer}</div> : null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

import { HostsView } from "./hosts-view";

const fixture: TopologyResponse = {
  control: { label: "Control", description: "clawctl CLI" },
  summary: { total_agents: 0, running: 0, total_hosts: 1 },
  connections: [],
  hosts: [{
    hostname: "192.0.2.10", alias: "wolf-i", user: "xclm", has_key: true,
    agent_count: 0, agents: [], os_family: "linux", status: "ready", last_seen: null, hardware: null,
    labels: { env: "production" },
    addresses: [
      { address: "192.0.2.10", is_primary: true, label: "lan" },
      { address: "100.64.0.1", is_primary: false, label: "tailscale" },
    ],
  }],
};
const updated: TopologyResponse = {
  ...fixture,
  hosts: [{ ...fixture.hosts[0], hostname: "192.0.2.20", addresses: [
    { address: "192.0.2.20", is_primary: true, label: "lan" },
    fixture.hosts[0].addresses[1],
  ] }],
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><HostsView /></QueryClientProvider>);
}

async function openEditor() {
  fireEvent.click(await screen.findByRole("button", { name: "View details for wolf-i" }));
  fireEvent.click(screen.getByRole("button", { name: "Edit address" }));
  fireEvent.change(screen.getByLabelText("New address"), { target: { value: "192.0.2.20" } });
  fireEvent.click(screen.getByRole("button", { name: "Save address" }));
}

describe("host address edit", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("dispatches the edit and refreshes both the row and selected details", async () => {
    let topologyReads = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/fleet/topology") return { ok: true, json: async () => ++topologyReads === 1 ? fixture : updated };
      return { ok: true, json: async () => ({ hostname: "192.0.2.20" }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    mount();
    await openEditor();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/hosts/wolf-i/address", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ hostname: "192.0.2.20" }) })));
    const row = await screen.findByRole("row", { name: /wolf-i.*192\.0\.2\.20/ });
    expect(within(row).getAllByText("192.0.2.20").length).toBeGreaterThan(0);
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getAllByText("192.0.2.20").length).toBeGreaterThan(0));
    expect(within(dialog).getByText("100.64.0.1")).toBeInTheDocument();
    expect(within(dialog).getByText("tailscale")).toBeInTheDocument();
    expect(within(dialog).getByText("lan")).toBeInTheDocument();
    expect(within(dialog).getByText("production")).toBeInTheDocument();
    expect(topologyReads).toBeGreaterThanOrEqual(2);
  });

  it("shows a failed edit without refreshing or discarding the existing details", async () => {
    const fetchMock = vi.fn(async (url: string) => url === "/api/fleet/topology"
      ? { ok: true, json: async () => fixture }
      : { ok: false, status: 409, text: async () => "Address already in use" });
    vi.stubGlobal("fetch", fetchMock);
    mount();
    await openEditor();
    expect(await screen.findByRole("alert")).toHaveTextContent("Address already in use");
    expect(screen.getByText("100.64.0.1")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/fleet/topology")).toHaveLength(1);
  });
});
