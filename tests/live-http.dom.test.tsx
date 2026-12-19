import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignIn from "@/app/sign-in/page";
import Settings from "@/app/settings/page";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const current = process.env.CLAWRIUM_LIVE_CURRENT_PASSWORD;
const next = process.env.CLAWRIUM_LIVE_NEXT_PASSWORD;

describe.skipIf(!base || !current || !next)("live exported GUI handlers", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("signs in and changes the password through the isolated HTTP server", async () => {
    let cookie = "";
    const networkFetch = globalThis.fetch;
    const liveFetch: typeof fetch = async (input, init) => {
      const response = await networkFetch(new URL(String(input), base).toString(), {
        ...init, headers: { ...(init?.headers || {}), ...(cookie ? { Cookie: cookie } : {}) },
      });
      const setCookie = response.headers.get("set-cookie");
      if (setCookie) cookie = setCookie.split(";", 1)[0];
      return response;
    };
    vi.stubGlobal("fetch", liveFetch);
    const user = userEvent.setup();
    render(<SignIn />);
    await user.type(screen.getByLabelText("Password"), current!);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(cookie).toMatch(/^clawrium_session=/));

    render(<Settings />);
    expect(await screen.findByText(/Version:/)).toBeVisible();
    await user.type(screen.getByLabelText("Current password"), current!);
    await user.type(screen.getByLabelText("New password"), next!);
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Password changed. Other sessions have been signed out.");
  });
});
