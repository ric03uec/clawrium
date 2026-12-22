/** Nonvisual DOM/component integration tests. JSDOM supplies no layout or font fidelity. */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import Catalogue from "@/app/catalogue/page";
import Layout from "@/app/layout";
import HostsPage from "@/app/hosts/page";
import SettingsPreview from "@/app/settings/page";
import SignInPreview from "@/app/sign-in/page";
import { PRIMITIVE_IDS } from "@/design-system/_registry";

describe("GUI preview DOM composition", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("places the supplied design-system scope on the shared body root without a viewport inset", () => {
    const html = renderToStaticMarkup(
      <Layout>
        <div data-testid="route-content">Route content</div>
      </Layout>,
    );
    expect(html).toContain(
      '<body class="iteration-design-system" style="padding:0">',
    );
    expect(html).toContain('<div data-testid="route-content">Route content</div>');
  });

  it("renders every registry primitive with its upstream component id and opens the real dialogs", async () => {
    const user = userEvent.setup();
    render(<Catalogue />);
    const renderedIds = new Set(
      [...document.querySelectorAll<HTMLElement>("[data-i7n-component]")].map(
        (element) => element.dataset.i7nComponent,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    expect(screen.getByRole("dialog", { name: "Catalogue dialog" })).toHaveAccessibleName("Catalogue dialog");
    expect(screen.getByText("Dialog content")).toBeVisible();
    for (const element of document.querySelectorAll<HTMLElement>("[data-i7n-component]")) renderedIds.add(element.dataset.i7nComponent);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Open confirmation" }));
    expect(screen.getByRole("dialog", { name: "Catalogue confirmation" })).toBeVisible();
    for (const element of document.querySelectorAll<HTMLElement>("[data-i7n-component]")) renderedIds.add(element.dataset.i7nComponent);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Choose preview agent" }));
    const picker = screen.getByRole("dialog", { name: "Choose preview agent" });
    for (const element of document.querySelectorAll<HTMLElement>("[data-i7n-component]")) renderedIds.add(element.dataset.i7nComponent);
    await user.type(within(picker).getByRole("searchbox", { name: "Search items" }), "Nova");
    await user.click(within(picker).getByText("Nova"));
    await user.click(within(picker).getByRole("button", { name: "Select" }));
    expect(screen.getByText("Selected: Nova")).toBeVisible();
    expect(PRIMITIVE_IDS).toHaveLength(43);
    for (const id of PRIMITIVE_IDS) expect(renderedIds).toContain(id);
  });

  it("changes catalogue tabs and filters/sorts the real data table", async () => {
    const user = userEvent.setup();
    render(<Catalogue />);
    await user.click(screen.getByRole("tab", { name: "States" }));
    expect(screen.getByRole("tab", { name: "States" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const table = screen.getByRole("region", { name: "Preview agents" });
    await user.type(
      screen.getByRole("searchbox", { name: "Search Preview agents" }),
      "Nova",
    );
    expect(within(table).getByText("Nova")).toBeVisible();
    expect(within(table).queryByText("Atlas")).not.toBeInTheDocument();
    await user.clear(
      screen.getByRole("searchbox", { name: "Search Preview agents" }),
    );
    fireEvent.click(within(table).getByRole("button", { name: /Name/ }));
    expect(within(table).getAllByRole("row")[1]).toHaveTextContent("Atlas");
  });

  it("composes the approved plain shell, footer, placeholders, and fixed-admin preview", () => {
    const { rerender } = render(<HostsPage />);
    for (const [name, href] of [
      ["Hosts", "/hosts"],
      ["Agents", "/agents"],
      ["Providers", "/providers"],
      ["Integrations", "/integrations"],
      ["Settings", "/settings"],
    ])
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
    expect(screen.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/ric03uec/clawrium",
    );
    expect(screen.getByText("Configuration")).toBeVisible();
    expect(screen.getByText("Agent fleet manager")).toBeVisible();
    expect(document.querySelector('[data-nav-style="plain"]')).toBeTruthy();
    expect(screen.getByLabelText("Collapse sidebar")).toBeEnabled();
    expect(screen.getByText(/v26\.12\.3/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Hosts" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText(/Manage host connectivity, initialization/)).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Add host" }).length).toBeGreaterThan(0);
    expect(
      document.querySelector('[data-i7n-name="preview.sidebar.settings"]'),
    ).toBeTruthy();
    rerender(<SettingsPreview />);
    expect(screen.getByLabelText("Current password")).toBeVisible();
    expect(screen.getByText("Change password")).toBeVisible();
    rerender(<SignInPreview />);
    expect(screen.getByLabelText("Administrator username")).toHaveAttribute(
      "autocomplete",
      "username",
    );
    expect(screen.getByLabelText("Password")).toHaveAttribute(
      "type",
      "password",
    );
    expect(
      screen.getByRole("button", { name: "Sign in" }),
    ).toBeEnabled();
  });

  it("requests a pasteable setup block, validates, initializes, and renders projected host state", async () => {
    const host = { name: "edge-1", kind: "host", address: "edge-1:22", labels: { role: "web" }, platform: "ubuntu/x86_64", platform_details: { os: "ubuntu", architecture: "x86_64" }, desired_state: "ready", actual_state: "initializing" };
    vi.stubGlobal("fetch", vi.fn(async (input, init) => {
      const url = String(input); const method = init?.method || "GET";
      const body = url.endsWith("/setup") ? { enrollment_id: "enrollment-1", setup: "curl --fail setup", expires_at: "2030-01-01T00:00:00Z" }
        : url.endsWith("/validate") ? { host: { ...host, actual_state: "verified" } }
          : url.endsWith("/initialize") ? { host, operation: { id: "op-1", type: "initialize", status: "running", lines: ["workflow initialize started"] } }
            : url.endsWith("/logs") ? { operations: [{ id: "op-1", type: "initialize", status: "running", lines: ["workflow initialize started"] }] }
              : url.endsWith("/edge-1") ? { host } : method === "GET" ? { hosts: [host] } : {};
      return new Response(JSON.stringify(body), { status: 200 });
    }));
    const user = userEvent.setup();
    render(<HostsPage />);
    await user.click(screen.getAllByRole("button", { name: "Add host" })[0]);
    await user.type(screen.getByLabelText("Host name"), "edge-1");
    await user.type(screen.getByLabelText("Address"), "edge-1:22");
    await user.clear(screen.getByLabelText("SSH user"));
    await user.type(screen.getByLabelText("SSH user"), "operator");
    await user.clear(screen.getByLabelText("Labels (JSON object)"));
    fireEvent.change(screen.getByLabelText("Labels (JSON object)"), { target: { value: '{"role":"web"}' } });
    await user.click(screen.getByRole("button", { name: "Request setup block" }));
    expect(await screen.findByTestId("host-setup-block")).toHaveTextContent("curl --fail setup");
    expect(screen.getByRole("button", { name: "Copy setup block" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Validate host" }));
    expect(await screen.findByText("Host verified. Initialize when you are ready to register it.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Initialize host" }));
    expect(await screen.findByText("Initialize operation started; following host readiness.")).toBeVisible();
    expect(screen.getByRole("button", { name: /initialize.*waiting/i })).toBeVisible();
    expect(screen.getAllByText("edge-1:22")[0]).toBeVisible();
    expect(screen.getByText("ready")).toBeVisible();
    expect(screen.getAllByText("initializing")[0]).toBeVisible();
  });

  it("renders recorded host observations and only checks on the explicit action", async () => {
    const host = { name: "status-edge", address: "edge.test:22", desired_state: "ready", actual_state: "unreachable", readiness: "unreachable", last_checked_at: "2030-01-02T03:05:05Z", last_observed_at: "2030-01-02T03:04:05Z", observation_age_seconds: 61, observation: { reachable: false, reason: "host unreachable" }, last_known_observation: { reachable: true, managed_state: "present", cpu: { logical_cores: 4 }, memory: { total_bytes: 1024 }, disk: { path: "/", total_bytes: 2048, free_bytes: 1024 } } };
    let checks = 0;
    vi.stubGlobal("fetch", vi.fn(async (input, init) => {
      const url = String(input); if (url.endsWith("/check")) { checks++; return new Response(JSON.stringify({ host }), { status: 200 }); }
      return new Response(JSON.stringify(url.endsWith("/status-edge") ? { host } : { hosts: [host] }), { status: 200 });
    }));
    const user = userEvent.setup();
    render(<HostsPage />);
    expect(await screen.findByRole("button", { name: "status-edge" })).toBeVisible();
    expect(checks).toBe(0);
    await user.click(screen.getByRole("button", { name: "status-edge" }));
    await user.click(await screen.findByRole("button", { name: "Check host" }));
    expect(checks).toBe(1);
    expect(await screen.findByRole("status")).toHaveTextContent("Host check: host unreachable");
    expect(screen.getAllByText(/61s ago/)[0]).toBeVisible();
    expect(screen.getByRole("region", { name: "Machine" })).toHaveTextContent("logical cores");
  });

  it("keeps an open detail attached to the stable host id after an external rename", async () => {
    let renamed = false;
    let removed = false;
    vi.stubGlobal("fetch", vi.fn(async (input) => {
      const url = String(input);
      const host = { id: "host-1", name: renamed ? "edge-renamed" : "edge-original", address: "edge.test:22", readiness: "ready" };
      if (url.endsWith("/api/hosts")) return new Response(JSON.stringify({ hosts: removed ? [] : [host] }));
      if (url.endsWith("/host-1")) return removed ? new Response(null, {status: 404}) : new Response(JSON.stringify({ host }));
      if (url.endsWith("/logs")) return new Response(JSON.stringify({ operations: [] }));
      if (url.includes("/api/hosts/")) return new Response(null, {status: 404});
      return new Response(JSON.stringify({}));
    }));
    const user = userEvent.setup();
    render(<HostsPage />);
    await user.click(await screen.findByRole("button", { name: "edge-original" }));
    renamed = true;
    await waitFor(() => expect(screen.getByRole("dialog", { name: "edge-renamed" })).toBeVisible(), { timeout: 1500 });
    removed = true;
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument(), {timeout: 1800});
  });

  it("names a host before deletion and only uses force after an unreachable failure", async () => {
    const host = { name: "delete-edge", address: "edge.test:22", desired_state: "ready", actual_state: "ready" };
    const requests: Array<{ url: string; method: string }> = [];
    vi.stubGlobal("fetch", vi.fn(async (input, init) => {
      const url = String(input); const method = init?.method || "GET";
      requests.push({ url, method });
      if (method === "DELETE" && url.endsWith("?force=true")) return new Response(JSON.stringify({ deleted: true, name: host.name, cleanupCommand: "clawrium-cleanup" }), { status: 200 });
      if (method === "DELETE") return new Response(JSON.stringify({ error: "host unreachable", forceEligible: true }), { status: 422 });
      return new Response(JSON.stringify(url.endsWith(`/${host.name}`) ? { host } : { hosts: [host] }), { status: 200 });
    }));
    const user = userEvent.setup();
    render(<HostsPage />);
    await user.click(await screen.findByRole("button", { name: host.name }));
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    expect(screen.getByRole("button", { name: "Delete host" })).toBeDisabled();
    await user.type(screen.getByLabelText(`Type ${host.name} to confirm deletion`), host.name);
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    expect(await screen.findByRole("alert", { name: "Deletion failed" })).toHaveTextContent("host unreachable");
    expect(requests.filter((request) => request.method === "DELETE")).toEqual([{ url: `/api/hosts/${host.name}`, method: "DELETE" }]);
    await user.click(screen.getByRole("button", { name: "Force delete host" }));
    expect(requests.filter((request) => request.method === "DELETE")).toEqual([{ url: `/api/hosts/${host.name}`, method: "DELETE" }, { url: `/api/hosts/${host.name}?force=true`, method: "DELETE" }]);
    expect(await screen.findByTestId("host-cleanup-command")).toHaveTextContent("clawrium-cleanup");
    expect(requests.filter((request) => request.method === "DELETE")).toEqual([
      { url: `/api/hosts/${host.name}`, method: "DELETE" },
      { url: `/api/hosts/${host.name}?force=true`, method: "DELETE" },
    ]);
  });

  it("keeps deletion failures and forced retries scoped to the selected host", async () => {
    const first = { name: "delete-first", address: "first.test:22", desired_state: "ready", actual_state: "ready" };
    const second = { name: "delete-second", address: "second.test:22", desired_state: "ready", actual_state: "ready" };
    let resolveFirstDelete: ((response: Response) => void) | undefined;
    const deletes: string[] = [];
    vi.stubGlobal("fetch", vi.fn((input, init) => {
      const url = String(input); const method = init?.method || "GET";
      if (method === "DELETE") {
        deletes.push(url);
        if (url.endsWith(`/${first.name}`)) return new Promise<Response>((resolve) => { resolveFirstDelete = resolve; });
        return Promise.resolve(new Response(JSON.stringify({ error: "host unreachable", forceEligible: false }), { status: 422 }));
      }
      const host = url.endsWith(`/${first.name}`) ? first : url.endsWith(`/${second.name}`) ? second : undefined;
      return Promise.resolve(new Response(JSON.stringify(host ? { host } : { hosts: [first, second] }), { status: 200 }));
    }));
    const user = userEvent.setup();
    render(<HostsPage />);
    await user.click(await screen.findByRole("button", { name: first.name }));
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    await user.type(screen.getByLabelText(`Type ${first.name} to confirm deletion`), first.name);
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: second.name }));
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    const secondConfirmation = screen.getByLabelText(`Type ${second.name} to confirm deletion`);
    expect(secondConfirmation).toHaveValue("");
    resolveFirstDelete?.(new Response(JSON.stringify({ error: "host unreachable", forceEligible: true }), { status: 422 }));
    await Promise.resolve();
    expect(screen.queryByRole("alert", { name: "Deletion failed" })).not.toBeInTheDocument();
    await user.type(secondConfirmation, second.name);
    await user.click(screen.getByRole("button", { name: "Delete host" }));
    expect(await screen.findAllByText("host unreachable")).toHaveLength(2);
    expect(screen.queryByRole("alert", { name: "Deletion failed" })).not.toBeInTheDocument();
    expect(deletes).toEqual([`/api/hosts/${first.name}`, `/api/hosts/${second.name}`]);
  });
});
