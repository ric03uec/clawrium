import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TopologyHost } from "@/lib/types";

vi.mock("@/components/ui/modal", () => ({
  Modal: ({
    open,
    children,
    footer,
    title,
  }: {
    open: boolean;
    children: React.ReactNode;
    footer?: React.ReactNode;
    title: string;
  }) =>
    open ? (
      <div role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
        <div>{footer}</div>
      </div>
    ) : null,
}));

vi.mock("@/components/ui/os-icon", () => ({
  OSIcon: ({ os }: { os: string }) => <span aria-label={os === "linux" ? "Linux" : "macOS"}>{os}</span>,
}));

vi.mock("@/design-system", () => ({
  AgentLogo: ({ kind }: { kind: string }) => <span data-testid={`agent-logo-${kind}`} />,
  Button: ({ children, onClick }: { children: React.ReactNode; onClick: () => void }) => (
    <button onClick={onClick}>{children}</button>
  ),
}));

vi.mock("@/components/ui/status-dot", () => ({
  StatusDot: ({ status }: { status: string }) => <span data-testid={`status-dot-${status}`} />,
}));

import { HostDetailModal } from "./host-detail-modal";

function makeHost(overrides: Partial<TopologyHost> = {}): TopologyHost {
  return {
    hostname: "wolf-i.example",
    alias: "wolf-i",
    user: "xclm",
    has_key: true,
    agent_count: 0,
    agents: [],
    addresses: [{ address: "192.0.2.10", is_primary: true, label: "lan" }],
    os_family: "linux",
    status: "ready",
    last_seen: "2026-12-10T12:00:00Z",
    hardware: {
      architecture: "x86_64",
      cores: 16,
      memtotal_mb: 32768,
      gpu: { present: false, vendor: null },
      product_name: null,
      system_vendor: null,
    },
    ...overrides,
  };
}

describe("HostDetailModal", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not remove or close when confirmation is cancelled", () => {
    const fetchMock = vi.fn();
    const onRemoved = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(false));
    render(<HostDetailModal host={makeHost()} onClose={vi.fn()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove host" }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining("wolf-i"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("deletes the confirmed host through the API and signals success", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ host: "wolf i", removed: true }) });
    const onRemoved = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    render(<HostDetailModal host={makeHost({ alias: "wolf i" })} onClose={vi.fn()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove host" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith("/api/hosts/wolf%20i", expect.objectContaining({ method: "DELETE" }));
  });

  it("sanitizes the visible host identity without changing the removal request target", async () => {
    const alias = "wolf\u202ei";
    const confirm = vi.fn().mockReturnValue(true);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ removed: true }) });
    const onRemoved = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("confirm", confirm);
    render(<HostDetailModal host={makeHost({ alias })} onClose={vi.fn()} onRemoved={onRemoved} />);

    expect(screen.getByRole("dialog", { name: "wolfi" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove host" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("'wolfi'"));
    expect(fetchMock).toHaveBeenCalledWith(`/api/hosts/${encodeURIComponent(alias)}`, expect.objectContaining({ method: "DELETE" }));
  });

  it("retains the host and displays removal errors", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network unavailable")));
    vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
    const onRemoved = vi.fn();
    render(<HostDetailModal host={makeHost()} onClose={vi.fn()} onRemoved={onRemoved} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove host" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Remove host failed: Network unavailable");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("posts a real verification and shows the returned outcome", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ host: "wolf-i", healthy: true, agents: [{ agent: "alpha", status: "healthy", detail: null }] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Re-verify connectivity" }));
    expect(await screen.findByText("Connectivity verification: Healthy")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/hosts/wolf-i/validate", expect.objectContaining({ method: "POST" }));
  });

  it("labels a simulated failure separately from real health", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ host: "wolf-i", healthy: false, simulated: true, agents: [{ agent: "alpha", status: "error", detail: "SSH failed" }] }) });
    vi.stubGlobal("fetch", fetchMock);
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Simulate SSH failure" }));
    expect(await screen.findByText("Simulation (not real host health): Failed")).toBeInTheDocument();
    expect(screen.getByText("alpha: error — SSH failed")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/hosts/wolf-i/validate/simulate", expect.objectContaining({ method: "POST" }));
  });

  it.each(["Re-verify connectivity", "Simulate SSH failure"])("shows request failure for %s", async (button) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network unavailable")));
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: button }));
    expect(await screen.findByText(/Request failed: Network unavailable/)).toBeInTheDocument();
  });

  it("shows an unhealthy real result", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ healthy: false, agents: [{ agent: "alpha", status: "unhealthy", detail: "probe failed" }] }) }));
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Re-verify connectivity" }));
    expect(await screen.findByText("Connectivity verification: Failed")).toBeInTheDocument();
  });
  it("returns null when host is null", () => {
    const { container } = render(
      <HostDetailModal host={null} onClose={() => {}} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders all four sections with Machine data", () => {
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Machine")).toBeInTheDocument();
    expect(screen.getByText("wolf-i.example")).toBeInTheDocument();
    expect(screen.getByText("x86_64")).toBeInTheDocument();
    expect(screen.getByText("16 cores")).toBeInTheDocument();
    expect(screen.getByText("32 GB")).toBeInTheDocument();
  });

  it("renders Connectivity section with address labels", () => {
    render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    expect(screen.getByText("Connectivity")).toBeInTheDocument();
    expect(screen.getByText("lan")).toBeInTheDocument();
    expect(screen.getByText("192.0.2.10")).toBeInTheDocument();
  });

  it("renders all addresses for a host with multiple labeled addresses", () => {
    const host = makeHost({
      addresses: [
        { address: "192.0.2.10", is_primary: true, label: "lan" },
        { address: "100.64.0.1", is_primary: false, label: "tailscale" },
      ],
    });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.getByText("lan")).toBeInTheDocument();
    expect(screen.getByText("192.0.2.10")).toBeInTheDocument();
    expect(screen.getByText("tailscale")).toBeInTheDocument();
    expect(screen.getByText("100.64.0.1")).toBeInTheDocument();
  });

  it("falls back to 'primary'/'address' labels when label is null", () => {
    const host = makeHost({
      addresses: [
        { address: "10.0.0.1", is_primary: true, label: null },
        { address: "10.0.0.2", is_primary: false, label: null },
      ],
    });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.getByText("primary")).toBeInTheDocument();
    expect(screen.getByText("address")).toBeInTheDocument();
  });

  it("renders SSH Identity with user, key configured/not-configured", () => {
    const { rerender } = render(<HostDetailModal host={makeHost()} onClose={() => {}} />);
    expect(screen.getByText("SSH Identity")).toBeInTheDocument();
    expect(screen.getByText("xclm")).toBeInTheDocument();
    expect(screen.getByText("Configured")).toBeInTheDocument();
    rerender(<HostDetailModal host={makeHost({ has_key: false })} onClose={() => {}} />);
    expect(screen.getByText("Not configured")).toBeInTheDocument();
  });

  it("renders Agents section with agent list", () => {
    const host = makeHost({
      agent_count: 1,
      agents: [
        {
          agent_key: "hermes-1",
          agent_name: "espresso",
          agent_type: "hermes",
          status: "running",
          model: "qwen3",
          version: "1.0",
          uptime: "1h",
          provider: "local",
          provider_type: "ollama",
          provider_endpoint: null,
          provider_accelerator_vendor: null,
        },
      ],
    });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.getByText(/Agents/)).toBeInTheDocument();
    expect(screen.getByText("espresso")).toBeInTheDocument();
    expect(screen.getByTestId("agent-logo-hermes")).toBeInTheDocument();
    expect(screen.getByTestId("status-dot-running")).toBeInTheDocument();
  });

  it("shows 'No agents installed' when agents list is empty", () => {
    render(<HostDetailModal host={makeHost({ agent_count: 0, agents: [] })} onClose={() => {}} />);
    expect(screen.getByText("No agents installed")).toBeInTheDocument();
  });

  it("shows 'No addresses configured' when addresses list is empty", () => {
    render(<HostDetailModal host={makeHost({ addresses: [] })} onClose={() => {}} />);
    expect(screen.getByText("No addresses configured")).toBeInTheDocument();
  });

  it("clicking Close invokes onClose", () => {
    const onClose = vi.fn();
    render(<HostDetailModal host={makeHost()} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("renders labels dict, ssh_key_type, and ssh_key_fingerprint when populated", () => {
    // Fixture shaped like /api/fleet/topology response: labels is a Record<string,string>
    const host = makeHost({
      labels: { env: "prod", region: "us-west" },
      ssh_key_type: "ed25519",
      ssh_key_fingerprint: "SHA256:abc123xyz",
    });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.getByText("env")).toBeInTheDocument();
    expect(screen.getByText("prod")).toBeInTheDocument();
    expect(screen.getByText("region")).toBeInTheDocument();
    expect(screen.getByText("us-west")).toBeInTheDocument();
    expect(screen.getByText("ed25519")).toBeInTheDocument();
    expect(screen.getByText("SHA256:abc123xyz")).toBeInTheDocument();
  });

  it("omits label rows, key type, and fingerprint on legacy hosts without those fields", () => {
    const host = makeHost({ labels: undefined, ssh_key_type: undefined, ssh_key_fingerprint: undefined });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.queryByText("Key Type")).not.toBeInTheDocument();
    expect(screen.queryByText("Fingerprint")).not.toBeInTheDocument();
    // existing fields still render
    expect(screen.getByText("xclm")).toBeInTheDocument();
    expect(screen.getByText("Configured")).toBeInTheDocument();
  });

  it("strips bidi-control characters from label keys and values", () => {
    const host = makeHost({
      labels: { "env‮prod": "us‏west" },
    });
    render(<HostDetailModal host={host} onClose={() => {}} />);
    expect(screen.getByText("envprod")).toBeInTheDocument();
    expect(screen.getByText("uswest")).toBeInTheDocument();
  });
});
