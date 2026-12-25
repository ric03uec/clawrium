// #1201 browser acceptance: every page, with every address outside the product
// blocked, asks for nothing elsewhere and draws its text with the design-system
// bundle's own fonts. It runs against the exported GUI with the HTTP interface
// answered here; signed in, a real server answers instead.
import { expect, test, type Page } from "@playwright/test";

const base = process.env.CLAWRIUM_LIVE_BASE_URL ?? "http://127.0.0.1:31801";
const password = process.env.CLAWRIUM_LIVE_SHELL_PASSWORD;

const pages = ["/", "/dashboard", "/hosts", "/sandboxes", "/sandboxes/new", "/agents", "/agents/new", "/providers", "/providers/new", "/integrations", "/settings", "/catalogue"];

// The font Chromium drew an element's own text with, and whether it came from
// the page's stylesheet rather than from the machine.
async function drawnWith(page: Page, selector: string) {
  const session = await page.context().newCDPSession(page);
  await session.send("DOM.enable");
  await session.send("CSS.enable");
  const { root } = await session.send("DOM.getDocument");
  const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector });
  const { fonts } = await session.send("CSS.getPlatformFontsForNode", { nodeId });
  await session.detach();
  return fonts.map(({ familyName, isCustomFont }) => ({ familyName, isCustomFont }));
}

test("no page asks another site for anything, and text is drawn with the bundled fonts", async ({ page, context }) => {
  test.setTimeout(90_000);
  const origin = new URL(base).origin;
  const outside: string[] = [];
  const fonts = new Set<string>();
  let signedIn = false;
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const session = url.pathname === "/api/auth/session";
    // The shell reads only this answer's status. With the server's own headers
    // (Cache-Control: no-store) Chromium keeps the unread request open and
    // "networkidle" never comes, so pass on the status and body without them.
    if (password && session) {
      const real = await route.fetch();
      return route.fulfill({ status: real.status(), contentType: "application/json", body: await real.text() });
    }
    if (password || !/^\/(api\/|healthz$)/.test(url.pathname)) return route.continue();
    const status = session ? (signedIn ? 200 : 401) : 404;
    return route.fulfill({ status, contentType: "application/json", body: session ? "{}" : '{"error":"not found"}' });
  });
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (/^(https?|wss?):$/.test(url.protocol) && url.origin !== origin) outside.push(request.url());
    if (request.resourceType() === "font") fonts.add(url.pathname);
  });
  const drawn = async (selector: string, family: string) => {
    await page.evaluate(() => document.fonts.ready);
    await expect
      .poll(() => drawnWith(page, selector), { message: `${new URL(page.url()).pathname} ${selector}` })
      .toEqual([{ familyName: family, isCustomFont: true }]);
  };

  await page.goto(`${base}/sign-in`);
  await drawn(".ds-brand-title", "Inter");
  // The brand title is the bundle's size.
  await expect(page.locator(".ds-brand-title")).toHaveCSS("font-size", "21px");
  if (password) {
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/sandboxes\/?$/);
  }
  signedIn = true;
  for (const path of pages) {
    await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
    await drawn(".ds-app-footer strong", "JetBrains Mono");
    await drawn(".ds-app-footer-links a", "Inter");
  }
  // No page draws text in the serif yet; load both of its faces to show they
  // are served here too.
  const serif = await page.evaluate(async () =>
    (await Promise.all(['16px "Instrument Serif"', 'italic 16px "Instrument Serif"'].map((font) => document.fonts.load(font))))
      .map((faces) => faces.map((face) => `${face.style} ${face.status}`)),
  );
  expect(serif).toEqual([["normal loaded"], ["italic loaded"]]);
  const files = [...fonts].map((path) => path.replace(/^\/_next\/static\/media\/([a-z0-9-]+?)\..*\.woff2$/, "$1")).sort();
  expect(files).toEqual(["instrument-serif-latin-400-italic", "instrument-serif-latin-400-normal", "inter-latin-wght-normal", "jetbrains-mono-latin-wght-normal"]);
  expect(outside).toEqual([]);
});
