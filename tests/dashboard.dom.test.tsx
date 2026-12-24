// The dashboard shows the totals and activity the server reports, and says so
// when there is nothing yet or nothing can be read.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Dashboard from "@/app/dashboard/page";

const answer = (status: number, body: unknown = {}) => {
  const fetch = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const totals = {
  agents: { total: 3, installed: 2 },
  hosts: { total: 2, attention: 1 },
  providers: { total: 1, valid: 0 },
  sandboxes: { total: 4, installed: 1 },
};
const at = "2026-01-02T03:04:05Z";

afterEach(() => vi.unstubAllGlobals());

describe("dashboard", () => {
  it("shows the totals and links each activity to its object and log", async () => {
    const fetch = answer(200, {
      ...totals,
      activity: [
        { id: "op-1", kind: "host", action: "initialize", status: "failed", subject: "build box", reference: "build", reason: "the host could not be reached over SSH", at },
        { id: "op-2", kind: "sandbox", action: "install", status: "succeeded", subject: "tools", reference: "tools-id", host: "build", host_name: "build box", at },
      ],
    });
    render(<Dashboard />);
    expect(await screen.findByText("2 of 3 installed")).toBeVisible();
    expect(screen.getByText("1 need attention")).toBeVisible();
    expect(screen.getByText("0 of 1 valid")).toBeVisible();
    expect(screen.getByText("1 of 4 installed")).toBeVisible();
    expect(screen.getByText("the host could not be reached over SSH")).toBeVisible();
    expect(screen.getAllByRole("link", { name: "View log" }).map((link) => link.getAttribute("href"))).toEqual([
      "/hosts/build/logs/?operation=op-1",
      "/sandboxes/tools-id/hosts/?host=build&view=details",
    ]);
    expect(screen.getByRole("link", { name: "tools" })).toHaveAttribute("href", "/sandboxes/tools-id/overview/");
    expect(fetch).toHaveBeenCalledWith("/api/dashboard", { credentials: "same-origin", cache: "no-store" });
  });

  it("offers the first steps when nothing has happened", async () => {
    answer(200, { ...totals, hosts: { total: 0, attention: 0 }, activity: null });
    render(<Dashboard />);
    expect(await screen.findByText("Nothing has happened yet. Add a provider, then create an agent.")).toBeVisible();
    expect(screen.getByText("None need attention")).toBeVisible();
    expect(screen.getByRole("button", { name: "Add provider" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Create agent" })).toBeEnabled();
  });

  it("does not show the server's error text", async () => {
    answer(500, { error: "internal database address" });
    render(<Dashboard />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load the dashboard.");
    expect(screen.getByText("Unavailable.")).toBeVisible();
    expect(screen.queryByText("internal database address")).not.toBeInTheDocument();
  });
});
