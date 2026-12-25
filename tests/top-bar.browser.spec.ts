// #1207 browser acceptance: the bundle's top bar is every page's title. It runs
// against the exported GUI with the HTTP interface answered here, so each state
// of a resource (loading, renamed, gone) can be set up exactly.
import { expect, test, type Page, type Route } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const base = process.env.CLAWRIUM_LIVE_BASE_URL ?? "http://127.0.0.1:31801";
// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

const at = "2026-01-02T03:04:05Z";
function records() {
  return {
    host: { id: "host-1", name: "edge", address: "edge.test:22", readiness: "ready", actual_state: "ready" } as Record<string, unknown>,
    sandbox: { name: "build tools", identifier: "build-tools", description: "", labels: {}, max_install_count: 1, user: "build-tools", key_fingerprint: "SHA256:fixture", hosts: [], agents: [] },
    agent: { name: "reviewer", identifier: "reviewer", type: "codex", state: "created", state_reason: "", version: "1.0.0", description: "", providers: [], default_provider: "", sandbox: { identifier: "build-tools", name: "build tools" }, hosts: [], created_at: at },
    provider: { name: "team key", type: "codex-api-key", description: "", labels: {}, default_model: "model-a", created_at: at, credential_changed_at: at, agents: [], not_applied: [] },
    // Resources that answer 404, and requests held until released.
    gone: new Set<string>(),
    held: new Map<string, Promise<void>>(),
  };
}
type Records = ReturnType<typeof records>;

async function serve(page: Page, state: Records) {
  const origin = new URL(base).origin;
  // A resource's address is served its section's page, as the kernel does.
  await page.route(
    (url) => /^\/(hosts|sandboxes|agents|providers)\/(?!new\/?$)[^/]+(\/[a-z]+)?\/$/.test(url.pathname),
    async (route) => {
      const section = new URL(route.request().url()).pathname.split("/")[1];
      await route.fulfill({ response: await route.fetch({ url: `${origin}/${section}/` }) });
    },
  );
  const answer = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname === "/healthz",
    async (route) => {
      const path = decodeURIComponent(new URL(route.request().url()).pathname);
      const method = route.request().method();
      await state.held.get(path);
      if (state.gone.has(path)) return answer(route, { error: "not found" }, 404);
      const change = method === "PATCH" || method === "PUT" ? route.request().postDataJSON() : null;
      const [, , kind, name, extra] = path.split("/");
      if (path === "/healthz") return answer(route, { status: "ok", version: "1", database: "connected", ansible_version: "1" });
      if (kind === "auth") return answer(route, {});
      if (kind === "settings") return answer(route, { default_max_install_count: 1, operation_limit: 1, gui_port: 0 });
      if (kind === "dashboard") {
        const none = { total: 0, installed: 0, attention: 0, valid: 0 };
        return answer(route, { agents: none, hosts: none, providers: none, sandboxes: none, activity: [] });
      }
      if (kind === "agent-types") return answer(route, { agent_types: [{ type: "codex", label: "Codex", provider_types: ["codex-api-key"], default_version: "1.0.0" }] });
      if (kind === "provider-types") return answer(route, { provider_types: [{ type: "codex-api-key", credential: "api-key" }] });
      if (extra === "logs") return answer(route, { operations: [] });
      if (kind === "hosts") {
        if (change) Object.assign(state.host, change);
        return answer(route, name ? { host: state.host } : { hosts: [state.host] });
      }
      if (kind === "sandboxes") {
        if (change) Object.assign(state.sandbox, change);
        return answer(route, name ? { sandbox: state.sandbox } : { sandboxes: [state.sandbox] });
      }
      if (kind === "agents") {
        if (change) Object.assign(state.agent, change);
        return answer(route, name ? { agent: state.agent } : { agents: [state.agent] });
      }
      if (kind === "providers") return answer(route, name ? { provider: state.provider } : { providers: [state.provider] });
      return answer(route, { error: `no fixture for ${path}` }, 500);
    },
  );
}

const heading = (page: Page) => page.locator("h1");
const subtitle = (page: Page) => page.locator(".ds-app-topbar-subtitle");

// The top bar holds the page's only h1; a subtitle makes it a link to the section.
async function expectTitle(page: Page, section: string, route: string, shown?: string) {
  await expect(heading(page)).toHaveCount(1);
  await expect(page.locator(".ds-app-topbar h1")).toHaveText(section);
  await expect(page.locator(".ds-app-topbar")).not.toContainText("Home");
  if (shown === undefined) {
    await expect(subtitle(page)).toHaveCount(0);
    await expect(heading(page).getByRole("link")).toHaveCount(0);
  } else {
    await expect(subtitle(page)).toHaveText(shown);
    await expect(heading(page).getByRole("link", { name: section, exact: true })).toHaveAttribute("href", `${route}/`);
  }
}

type Expected = [path: string, section: string, shown?: string];
const listAndCreate: Expected[] = [
  ["/hosts/", "Hosts"],
  ["/sandboxes/", "Sandboxes"],
  ["/agents/", "Agents"],
  ["/agents/?view=topology", "Agents"],
  ["/providers/", "Providers"],
  ["/sandboxes/new/", "Sandboxes", "Create sandbox"],
  ["/agents/new/", "Agents", "Create agent"],
  ["/providers/new/", "Providers", "Add provider"],
];
const pages: Expected[] = [
  ["/dashboard/", "Dashboard"],
  ["/settings/", "Settings"],
  ["/integrations/", "Integrations"],
  ["/catalogue/", "Design system catalogue"],
  ...listAndCreate,
  ...["overview", "sandboxes", "logs", "settings"].map((tab): Expected => [`/hosts/host-1/${tab}/`, "Hosts", "edge"]),
  ...["overview", "agents", "hosts", "settings"].map((tab): Expected => [`/sandboxes/build-tools/${tab}/`, "Sandboxes", "build tools"]),
  ...["overview", "providers", "settings"].map((tab): Expected => [`/agents/reviewer/${tab}/`, "Agents", "reviewer"]),
  ["/providers/team%20key/", "Providers", "team key"],
];
// The titles and help lines the pages had below the top bar.
const removed = [
  "Agents, hosts and providers across your fleet.",
  "Manage host connectivity, initialization and operations.",
  "A sandbox is a Linux user space. Create it once, then install it on any number of hosts.",
  "No host changes until the sandbox is installed.",
  "An agent lives in one sandbox and uses providers to reach a model.",
  "Agents are deployed when their sandbox is installed or synced.",
  "A provider is one credential for a model service.",
  "The server that manages your fleet, and its defaults.",
  "Fleet dashboard",
];

test("every page is titled by the top bar alone", async ({ page }) => {
  test.setTimeout(120_000);
  await serve(page, records());
  for (const [path, section, shown] of pages) {
    await test.step(path, async () => {
      await page.goto(`${base}${path}`);
      await expectTitle(page, section, `/${path.split("/")[1]}`, shown);
      // The page has painted its own content before absence is checked.
      await expect(page.locator(".ds-app-page > *").first()).toBeVisible();
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      await expect(page.locator(".ds-page-header")).toHaveCount(0);
      for (const title of [section, shown].filter((each): each is string => Boolean(each)))
        await expect(page.locator(".ds-app-page").getByRole("heading", { name: title, exact: true })).toHaveCount(0);
      for (const line of removed) await expect(page.getByText(line)).toHaveCount(0);
    });
  }
  for (const [path, button] of [["/hosts/", "Add host"], ["/sandboxes/", "Create sandbox"], ["/agents/", "Create agent"], ["/providers/", "Add provider"]]) {
    await page.goto(`${base}${path}`);
    await expect(page.locator(".ds-app-page").getByRole("button", { name: button, exact: true })).toBeVisible();
  }
});

test("a title with a subtitle links back to the section's page", async ({ page }) => {
  await serve(page, records());
  for (const [path, section, shown] of pages.filter((each) => each[2])) {
    await page.goto(`${base}${path}`);
    await expect(subtitle(page)).toHaveText(shown!);
    await heading(page).getByRole("link", { name: section, exact: true }).click();
    await expect(page).toHaveURL(`${new URL(base).origin}/${path.split("/")[1]}/`);
    await expectTitle(page, section, `/${path.split("/")[1]}`);
  }
});

const renamable = [
  { kind: "host", section: "Hosts", address: "/hosts/host-1/settings/", api: "/api/hosts/host-1", field: "Host name", before: "edge" },
  { kind: "sandbox", section: "Sandboxes", address: "/sandboxes/build-tools/settings/", api: "/api/sandboxes/build-tools", field: "Name", before: "build tools" },
  { kind: "agent", section: "Agents", address: "/agents/reviewer/settings/", api: "/api/agents/reviewer", field: "Name", before: "reviewer" },
] as const;

for (const { kind, section, address, field, before } of renamable) {
  test(`a renamed ${kind} is named in the subtitle without a reload`, async ({ page }) => {
    const state = records();
    await serve(page, state);
    await page.goto(`${base}${address}`);
    await expect(subtitle(page)).toHaveText(before);
    await page.evaluate(() => Object.assign(window, { unreloaded: true }));
    await page.getByRole("button", { name: "Edit name", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(field, { exact: true }).fill("renamed here");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(subtitle(page)).toHaveText("renamed here");
    // Another client renames it, to a name with a format character.
    state[kind].name = "else\u202ewhere";
    await expect(subtitle(page)).toHaveText("else\\u202ewhere");
    await expectTitle(page, section, `/${address.split("/")[1]}`, "else\\u202ewhere");
    expect(await page.evaluate(() => "unreloaded" in window)).toBe(true);
  });
}

test("a resource that is loading or not found is never named", async ({ page }) => {
  const state = records();
  await serve(page, state);
  for (const [section, address, api, name] of [
    ["Hosts", "/hosts/host-1/overview/", "/api/hosts/host-1", "edge"],
    ["Sandboxes", "/sandboxes/build-tools/overview/", "/api/sandboxes/build-tools", "build tools"],
    ["Agents", "/agents/reviewer/overview/", "/api/agents/reviewer", "reviewer"],
    ["Providers", "/providers/team%20key/", "/api/providers/team key", "team key"],
  ]) {
    await test.step(section, async () => {
      const route = `/${address.split("/")[1]}`;
      let release = () => {};
      state.held.set(api, new Promise<void>((done) => (release = done)));
      await page.goto(`${base}${address}`);
      await expectTitle(page, section, route, "Loading…");
      state.held.delete(api);
      release();
      await expectTitle(page, section, route, name);
      state.gone.add(api);
      // A provider's page reads on demand; the others keep reading.
      if (section === "Providers") await page.reload();
      await expectTitle(page, section, route, "Not found");
      state.gone.delete(api);
    });
  }
});

test("a host that is still being set up is named", async ({ page }) => {
  const state = records();
  state.host = { name: "waiting", address: "waiting.test:22", enrollment_id: "enrollment-1", setup: "echo fixture", actual_state: "pending" };
  await serve(page, state);
  await page.goto(`${base}/hosts/waiting/overview/`);
  await expectTitle(page, "Hosts", "/hosts", "waiting");
  await expect(page.locator(".ds-app-page").getByRole("heading", { name: "waiting", exact: true })).toHaveCount(0);
});

test("the top bar is the bundle's own, in both themes and in a narrow window", async ({ page }) => {
  const state = records();
  state.agent.name = `reviewer-${"long".repeat(30)}`;
  await serve(page, state);
  // No product stylesheet styles the top bar.
  const sheets = readdirSync("src/app", { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".css"));
  expect(sheets.length).toBeGreaterThan(0);
  for (const sheet of sheets) expect(readFileSync(join("src/app", sheet), "utf8"), sheet).not.toContain("ds-app-topbar");

  for (const theme of ["light", "dark"]) {
    for (const [width, height] of [[1440, 960], [390, 844]]) {
      await test.step(`${theme} ${width}`, async () => {
        await page.setViewportSize({ width, height });
        await page.goto(`${base}/agents/reviewer/overview/`);
        await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
        await expect(subtitle(page)).toHaveText(state.agent.name);
        const bar = page.locator(".ds-app-topbar");
        const link = heading(page).getByRole("link");
        for (const title of [heading(page), link]) {
          await expect(title).toHaveCSS("font-size", "26px");
          await expect(title).toHaveCSS("font-weight", "700");
          await expect(title).toHaveCSS("font-family", /Inter/);
        }
        // The link looks like the title it is.
        await expect(link).toHaveCSS("color", await heading(page).evaluate((element) => getComputedStyle(element).color));
        await expect(bar).toHaveCSS("height", "72px");
        await expect(bar).toHaveCSS("margin-left", "-32px");
        await expect(bar).toHaveCSS("padding-left", "32px");
        await expect(subtitle(page)).toHaveCSS("font-size", "13px");
        await expect(subtitle(page)).toHaveCSS("text-overflow", "ellipsis");

        // The long name is cut short; nothing is pushed out of the bar.
        expect(await subtitle(page).evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
        const actions = (await bar.locator(".ds-app-topbar-actions").boundingBox())!;
        for (const left of [heading(page), subtitle(page)]) {
          const box = (await left.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(actions.x);
        }
        for (const action of await bar.locator(".ds-app-topbar-actions a").all()) await expect(action).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.screenshot({ path: test.info().outputPath(`1207-top-bar-${theme}-${width}.png`) });
      });
    }
  }

  // Every section's title and actions fit a narrow window.
  for (const [path] of pages) {
    await test.step(`narrow ${path}`, async () => {
      await page.goto(`${base}${path}`);
      await expect(heading(page)).toBeVisible();
      await expect(page.locator(".ds-app-page > *").first()).toBeVisible();
      const actions = (await page.locator(".ds-app-topbar-actions").boundingBox())!;
      const box = (await heading(page).boundingBox())!;
      expect(box.x + box.width, path).toBeLessThanOrEqual(actions.x);
      expect(box.height, path).toBeLessThanOrEqual(72);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
      await page.screenshot({ path: test.info().outputPath(`1207-narrow-${path.replaceAll(/[^a-z0-9]+/gi, "-")}.png`) });
    });
  }
});
