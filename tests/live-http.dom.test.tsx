import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignIn from "@/app/sign-in/page";
import Settings from "@/app/settings/page";
import { PreviewShell } from "@/app/_components/preview-shell";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const current = process.env.CLAWRIUM_LIVE_CURRENT_PASSWORD;
const next = process.env.CLAWRIUM_LIVE_NEXT_PASSWORD;
const postCli = process.env.CLAWRIUM_LIVE_POST_CLI === "1";

function installLiveCookieBridge() {
  let cookie = "";
  const networkFetch = globalThis.fetch;
  const liveFetch: typeof fetch = async (input, init) => {
    const response = await networkFetch(new URL(String(input), base).toString(), {
      ...init, headers: { ...(init?.headers || {}), ...(cookie ? { Cookie: cookie } : {}) },
    });
    const setCookie = response.headers.get("set-cookie");
    if (setCookie) cookie = /max-age=0/i.test(setCookie) ? "" : setCookie.split(";", 1)[0];
    return response;
  };
  vi.stubGlobal("fetch", liveFetch);
  return { cookie: () => cookie, networkFetch };
}

describe.skipIf(!base || !current || !next)("live exported GUI handlers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.skipIf(postCli)("signs in and changes the password through the isolated HTTP server", async () => {
    const bridge = installLiveCookieBridge();
    const user = userEvent.setup();
    const signIn = render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), current!);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(bridge.cookie()).toMatch(/^clawrium_session=/));
    signIn.unmount();

    render(<Settings />);
    expect(await screen.findByText("26.12.5")).toBeVisible();
    expect(screen.getByText("connected")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Edit password" }));
    await user.type(screen.getByLabelText("Current password"), current!);
    await user.type(screen.getByLabelText("New password"), next!);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Password changed. Other sessions have been signed out.");
  });

  it.skipIf(!postCli)("rejects the old GUI password, accepts the CLI password, and logs out through the exported shell", async () => {
    const bridge = installLiveCookieBridge();
    const user = userEvent.setup();
    const oldSignIn = render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), current!);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to sign in. Check your password and try again.");
    oldSignIn.unmount();

    const newSignIn = render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), next!);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(bridge.cookie()).toMatch(/^clawrium_session=/));
    newSignIn.unmount();

    const staleCookie = bridge.cookie();

    render(<PreviewShell title="Hosts">content</PreviewShell>);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(bridge.cookie()).toBe(""));
    const session = await bridge.networkFetch(new URL("/api/auth/session", base), { headers: { Cookie: staleCookie } });
    expect(session.status).toBe(401);
    expect(session.headers.get("cache-control")).toBe("no-store");
  });
});
