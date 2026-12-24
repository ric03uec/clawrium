import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import Settings from "@/app/settings/page";
import SignIn from "@/app/sign-in/page";
import { PreviewShell } from "@/app/_components/preview-shell";

const response = (status: number, body = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
afterEach(() => vi.unstubAllGlobals());

describe("browser authentication interactions", () => {
  it("revalidates sign-in restoration without using a cached session", async () => {
    const fetch = vi.fn().mockResolvedValue(response(401));
    vi.stubGlobal("fetch", fetch);
    render(<SignIn />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
  });

  it("submits the fixed admin identity, reports a wrong password safely, and restores the enabled state", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(response(401, { error: "invalid username or password" }))
      .mockResolvedValueOnce(response(401, { error: "invalid username or password" }));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to sign in. Check your password and try again.");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
    expect(fetch).toHaveBeenCalledWith("/api/auth/sign-in", expect.objectContaining({ body: JSON.stringify({ username: "admin", password: "wrong-password" }), credentials: "same-origin" }));
  });

  it("shows a safe network failure and prevents a second sign-in while pending", async () => {
    let settle!: (value: Response) => void;
    const fetch = vi.fn((url: string) => url === "/api/auth/sign-in" ? new Promise<Response>((resolve) => { settle = resolve; }) : Promise.resolve(response(401)));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), "long-enough-password");
    const submit = screen.getByRole("button", { name: "Sign in" });
    fireEvent.click(submit); fireEvent.click(submit);
    expect(fetch.mock.calls.filter(([url]) => url === "/api/auth/sign-in")).toHaveLength(1);
    settle(response(503));
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to sign in. Check your password and try again.");
  });

  it("loads live settings, saves a password, and never renders arbitrary API errors", async () => {
    const fetch = vi.fn((url: string) => Promise.resolve(url === "/healthz" ? response(200, { version: "26.12.4", database: "connected" }) : url === "/api/settings" ? response(200, { default_max_install_count: 3, operation_limit: 2, gui_port: 12000 }) : url === "/api/auth/password" ? response(500, { error: "internal database address" }) : response(200, { status: "signed in" })));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Settings />);
    expect(await screen.findByText("26.12.4")).toBeVisible();
    expect(screen.getByText("connected")).toBeVisible();
    expect(await screen.findByText("12000")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Edit password" }));
    await user.type(screen.getByLabelText("Current password"), "old-password-123");
    await user.type(screen.getByLabelText("New password"), "new-password-456");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to change password. Please try again.");
    expect(screen.queryByText("internal database address")).not.toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith("/api/auth/password", expect.objectContaining({ body: JSON.stringify({ current_password: "old-password-123", new_password: "new-password-456" }) }));
  });

  it("saves the default max install count and refuses less than 1", async () => {
    const fetch = vi.fn((url: string, init?: RequestInit) => Promise.resolve(url === "/api/settings" && init?.method === "PUT" ? response(200) : url === "/api/settings" ? response(200, { default_max_install_count: 3, operation_limit: 2, gui_port: 12000 }) : response(200, { version: "26.12.4", database: "connected" })));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Settings />);
    await screen.findByText("12000");
    await user.click(screen.getByRole("button", { name: "Edit default max install count" }));
    const input = screen.getByRole("spinbutton");
    await user.clear(input);
    await user.type(input, "0");
    // Submitted past the field's own minimum, as an assistive tool can.
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByRole("alert")).toHaveTextContent("Default max install count must be a whole number of 1 or more.");
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
    await user.clear(input);
    await user.type(input, "7");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Default max install count saved.");
    expect(screen.getByText("7")).toBeVisible();
    expect(fetch).toHaveBeenLastCalledWith("/api/settings", expect.objectContaining({ method: "PUT", body: JSON.stringify({ default_max_install_count: 7 }) }));
  });

  it("shows status load failure and supports successful password completion", async () => {
    const fetch = vi.fn((url: string) => url === "/healthz" ? Promise.reject(new Error("offline")) : Promise.resolve(response(200, url === "/api/auth/password" ? { status: "password changed" } : { status: "signed in" })));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<Settings />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Server status is unavailable.");
    await user.click(screen.getByRole("button", { name: "Edit password" }));
    await user.type(screen.getByLabelText("Current password"), "old-password-123");
    await user.type(screen.getByLabelText("New password"), "new-password-456");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Password changed. Other sessions have been signed out.");
    expect(screen.queryByLabelText("Current password")).not.toBeInTheDocument();
    // Reopening the dialog starts with empty fields.
    await user.click(screen.getByRole("button", { name: "Edit password" }));
    expect(screen.getByLabelText("Current password")).toHaveValue("");
    expect(screen.getByLabelText("New password")).toHaveValue("");
  });

  it("keeps the protected shell visible on logout failure and sends exactly one logout request", async () => {
    let rejectLogout!: (reason: Error) => void;
    const fetch = vi.fn((url: string) => url === "/api/auth/logout" ? new Promise<Response>((_, reject) => { rejectLogout = reject; }) : Promise.resolve(response(200, { status: "signed in" })));
    vi.stubGlobal("fetch", fetch);
    const user = userEvent.setup();
    render(<PreviewShell title="Hosts">content</PreviewShell>);
    const logout = screen.getByRole("button", { name: "Sign out" });
    fireEvent.click(logout); fireEvent.click(logout); rejectLogout(new Error("offline"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Unable to sign out. Please try again."));
    expect(fetch.mock.calls.filter(([url]) => url === "/api/auth/logout")).toHaveLength(1);
    expect(screen.getByText("content")).toBeVisible();
  });

  it("revalidates the protected session on pageshow without a cached response", async () => {
    const fetch = vi.fn().mockResolvedValue(response(401));
    vi.stubGlobal("fetch", fetch);
    render(<PreviewShell title="Hosts">content</PreviewShell>);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    fireEvent(window, new Event("pageshow"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch).toHaveBeenLastCalledWith("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
  });
});
