import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ key: "" }));
const inventory = vi.hoisted(() => ({ state: "populated" }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(route.key ? { key: route.key } : {}),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks", () => ({
  useTopology: () => ({ data: { hosts: inventory.state === "empty" ? [] : [
    { hostname: "host.example", alias: "my host", os_family: "linux", status: "ready", agents: [
      { agent_key: "host/other", agent_name: "Other", agent_type: "hermes", status: "running", provider_endpoint: "http://other:11434" },
      { agent_key: "host/agent", agent_name: "Assistant", agent_type: "hermes", status: "running", provider_endpoint: "http://selected:11434" },
    ] },
    { hostname: "empty.example", alias: "", agents: [] },
  ] }, isLoading: inventory.state === "loading", error: inventory.state === "error" ? new Error("Network unavailable") : null }),
  useFleetHealth: vi.fn(),
  useAgent: () => ({ data: { agent_key: "host/agent", agent_name: "Assistant", agent_type: "hermes", host: "host.example", host_alias: "my host", status: "running", provider: "local", provider_type: "ollama", model: "demo", version: "1", uptime: "1m" }, isLoading: false }),
  useAgentHealth: () => ({ data: undefined }),
}));
vi.mock("@/components/dashboard", () => ({ AgentTable: () => <div>Agent list</div> }));
vi.mock("@/components/agent-detail", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/agent-detail")>(),
  AgentHeader: () => null,
  AgentMetrics: () => null,
}));

import AgentsPage from "./page";

describe("Agents graph tab", () => {
  afterEach(() => {
    inventory.state = "populated";
    route.key = "";
  });

  it("renders inventory host cards and agent links rather than a React Flow canvas", () => {
    render(<AgentsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Graph" }));
    const panel = screen.getByRole("tabpanel");
    expect(panel.querySelectorAll('[data-i7n-component="host-card"]')).toHaveLength(2);
    expect(within(panel).getByRole("link", { name: "my host" })).toHaveAttribute("href", "/hosts?open=my%20host");
    expect(within(panel).getByRole("link", { name: "empty.example" })).toHaveAttribute("href", "/hosts?open=empty.example");
    expect(within(panel).getByRole("link", { name: /Assistant/ })).toHaveAttribute("href", "/agents?key=host%2Fagent");
    expect(within(panel).getByText("No agents on this host.")).toBeInTheDocument();
    expect(panel.querySelector(".react-flow")).not.toBeInTheDocument();
  });

  it("shows the selected agent's provider endpoint from topology in detail", () => {
    route.key = "host/agent";
    render(<AgentsPage />);
    expect(screen.getByText("http://selected:11434")).toBeInTheDocument();
    expect(screen.queryByText("http://other:11434")).not.toBeInTheDocument();
  });

  it.each([
    ["loading", "Loading hosts..."],
    ["error", "Failed to load hosts: Network unavailable"],
    ["empty", "No hosts registered yet."],
  ])("reports the %s inventory state in the graph tab", (state, message) => {
    inventory.state = state;
    render(<AgentsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Graph" }));

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByText(message)).toBeInTheDocument();
    if (state === "error") expect(within(panel).getByRole("alert")).toHaveTextContent(message);
    expect(panel.querySelector('[data-i7n-component="host-card"]')).not.toBeInTheDocument();
  });
});
