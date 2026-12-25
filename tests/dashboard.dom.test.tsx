// The dashboard shows the totals and activity the server reports, and says so
// when there is nothing yet or nothing can be read.
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Dashboard from "@/app/dashboard/page";

const answer = (status: number, totals: unknown = {}, activity: unknown[] = []) => {
  const fetch = vi.fn().mockImplementation((path: string) =>
    Promise.resolve(new Response(JSON.stringify(path === "/api/dashboard" ? totals : { activity, total: activity.length }), { status })),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const totals = {
  agents: { total: 3, installed: 2 },
  hosts: { total: 2, attention: 0 },
  providers: { total: 2, valid: 0, used: 1 },
  sandboxes: { total: 4, installed: 1 },
};
const none = {
  agents: { total: 0, installed: 0 },
  hosts: { total: 0, attention: 0 },
  providers: { total: 0, valid: 0, used: 0 },
  sandboxes: { total: 0, installed: 0 },
};

afterEach(() => vi.unstubAllGlobals());

describe("dashboard", () => {
  it("counts sandboxes, hosts and providers and reads the activity", async () => {
    const fetch = answer(200, totals);
    render(<Dashboard />);
    expect(await screen.findByText("1 on a host")).toBeVisible();
    expect(screen.getByText("All ready")).toBeVisible();
    expect(screen.getByText("1 used by an agent")).toBeVisible();
    expect(screen.getByText("No activity yet.")).toBeVisible();
    for (const path of ["/api/dashboard", "/api/activity?size=50"]) {
      expect(fetch).toHaveBeenCalledWith(path, { credentials: "same-origin", cache: "no-store" });
    }
  });

  it("offers the first steps when there is nothing at all", async () => {
    answer(200, none);
    render(<Dashboard />);
    expect(await screen.findByText("Nothing to show yet")).toBeVisible();
    expect(screen.getByRole("button", { name: "Add a host" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Create sandbox" })).toBeEnabled();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("does not show the server's error text", async () => {
    answer(500, { error: "internal database address" });
    render(<Dashboard />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load the dashboard.");
    expect(screen.getByText("Unavailable.")).toBeVisible();
    expect(screen.queryByText("internal database address")).not.toBeInTheDocument();
  });
});
