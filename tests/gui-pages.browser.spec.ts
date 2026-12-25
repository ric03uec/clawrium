// #1179 browser acceptance: the provider, agent, sandbox and host pages
// together. The operations on them are covered by the specs of the issues that
// added them; this is what the finished pages add. Runs in an owned
// host-operations fixture with the test host; every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { openHostDetail } from "./browser-fixture";
import { agentType, chooseProviders, createAgent, openAgent } from "./create-flow";
import { captureScreen } from "./screen-captures";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
const env = { ...process.env, CLAWRIUM_CONFIG_DIR: `${process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR}-gui-pages` };
test.skip(!base || !password || !clawctl || !project, "requires the owned authenticated browser fixture");

const harness = (...args: string[]) => execFileSync("scripts/test-host.sh", args, { encoding: "utf8" });
const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });

async function signIn(page: Page) {
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes\/?$/, { timeout: 15_000 });
}
async function api(page: Page, method: string, path: string, data?: unknown) {
  const response = await page.request.fetch(`${base}${path}`, { method, data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const tabs = (page: Page, of: "agents" | "sandboxes") => named(page, `${of}.tab-nav.sections`).getByRole("link");
const agentsTable = (page: Page) => named(page, "sandboxes.agents.table");
const addAgent = (page: Page) => named(page, "sandboxes.agents.add");
const needsSync = (page: Page) => page.locator("main").getByRole("status").filter({ hasText: "Changes are not yet on" });
const confirmation = (page: Page) => page.getByRole("dialog", { name: /^Delete / });
// Every control and table on the page belongs to a design-system component.
const outsideBundle = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, input, textarea, select, table, [role=dialog]")]
      .filter((element) => !element.closest("[data-i7n-name], [data-i7n-component]") && !element.closest("nextjs-portal"))
      .map((element) => element.outerHTML.slice(0, 120)),
  );

test("the provider, agent, sandbox and host pages work together @gui-1179", async ({ page }) => {
  test.setTimeout(420_000);
  // What the pages ask for and everything the browser receives is kept.
  const requests: string[] = [];
  const bodies: Promise<string>[] = [];
  page.on("request", (request) => {
    if (["document", "fetch", "xhr"].includes(request.resourceType())) requests.push(request.url());
  });
  page.on("requestfinished", (request) => bodies.push(request.response().then((response) => response?.text() ?? "").catch(() => "")));
  // Addresses outside the product are blocked for the whole flow (#1201).
  const outside: string[] = [];
  await page.context().route((url) => url.origin !== new URL(base!).origin, (route) => {
    outside.push(route.request().url());
    return route.abort();
  });
  await signIn(page);
  // The kernel serves the bundle's fonts itself.
  const faces = await page.evaluate(async () =>
    (await Promise.all(['16px "Inter"', '16px "JetBrains Mono"'].map((font) => document.fonts.load(font)))).map((loaded) => loaded.map((face) => face.status)),
  );
  expect(faces).toEqual([["loaded"], ["loaded"]]);
  harness("acquire");
  try {
    const key = "sk-fixture-gui-pages-key";
    for (const name of ["pages gui one", "pages gui empty"]) await api(page, "POST", "/api/sandboxes", { name });
    await api(page, "POST", "/api/providers", { name: "pages gui key", type: "codex-api-key", credential: key, model: "gpt-6.3-astra" });

    // The navigation leads to real pages; Integrations is still a placeholder.
    for (const link of ["Agents", "Providers"]) {
      await page.getByRole("link", { name: link, exact: true }).click();
      await expect(page.locator("h1")).toHaveText(link);
      await expect(page.getByText("Coming soon")).toHaveCount(0);
    }
    await page.goto(`${base}/integrations/`);
    await expect(page.locator("main")).toContainText("Integrations come later.");
    await expect(page.locator("main table")).toHaveCount(0);

    // Add agent is always shown, and opens the create page on this sandbox.
    await page.goto(`${base}/sandboxes/pages-gui-one/overview/`);
    await expect(named(page, "sandboxes.key-value-list.details")).toContainText("0 agents");
    await expect(agentsTable(page)).toHaveCount(0);
    await expect(tabs(page, "sandboxes")).toHaveText(["Overview", "Agents (0)", "Hosts (0)", "Settings"]);
    await tabs(page, "sandboxes").filter({ hasText: "Agents" }).click();
    await expect(page).toHaveURL(/\/sandboxes\/pages-gui-one\/agents\/$/);
    await expect(agentsTable(page)).toContainText("No agents in this sandbox.");
    await expect(page.getByText("This sandbox already has")).toHaveCount(0);
    await addAgent(page).click();
    await expect(named(page, "create-flow.card.step")).toContainText("Sandbox: pages gui one");
    // An agent has no hosts of its own and no max install count.
    await expect(page.getByLabel(/^hosts?$|max install/i)).toHaveCount(0);
    await createAgent(page, { name: "Pages Agent" });
    await expect(page.getByLabel(/^hosts?$|max install/i)).toHaveCount(0);
    await chooseProviders(page, ["pages gui key"]);
    await openAgent(page);
    await expect(page).toHaveURL(/\/agents\/pages-agent\/$/);

    // The agent page: an address from the identifier and three tabs.
    await expect(tabs(page, "agents")).toHaveText(["Overview", "Providers (1)", "Settings"]);
    const main = page.locator("main");
    for (const [tab, shown, hidden] of [
      ["Overview", "agents.key-value-list.details", "agents.providers.table"],
      ["Providers", "agents.providers.table", "agents.settings.actions"],
      ["Settings", "agents.settings.danger", "agents.key-value-list.details"],
    ]) {
      await tabs(page, "agents").filter({ hasText: tab }).click();
      await expect(named(page, shown)).toBeVisible();
      await expect(named(page, hidden)).toHaveCount(0);
      await expect(main).not.toContainText(/max install count/i);
      await expect(tabs(page, "agents").filter({ hasText: /^Hosts/ })).toHaveCount(0);
      expect(await outsideBundle(page)).toEqual([]);
    }
    await expect(named(page, "agents.settings.actions").getByRole("button")).toHaveText(["Edit", "Edit"]);
    await expect(main.locator("section").last()).toHaveAttribute("data-tone", "danger");

    // Another create for a taken sandbox says why.
    await page.goto(`${base}/agents/new/?sandbox=pages-gui-one`);
    await expect(agentType(page, "Codex")).toBeDisabled();
    await expect(named(page, "create-flow.card.step")).toContainText("already in this sandbox: Pages Agent");

    // With an agent of every type, Add agent is disabled and says why.
    await page.goto(`${base}/sandboxes/pages-gui-one/agents/`);
    await expect(addAgent(page)).toBeEnabled();
    await api(page, "POST", "/api/agents", { name: "Pages Pi", type: "pi", sandbox: "pages-gui-one" });
    await api(page, "POST", "/api/agents", { name: "Pages Claude", type: "claude-code", sandbox: "pages-gui-one" });
    await page.reload();
    await expect(addAgent(page)).toBeDisabled();
    await expect(page.getByText("This sandbox already has a Codex, a Pi and a Claude Code agent.", { exact: true })).toBeVisible();
    await api(page, "DELETE", "/api/agents/pages-pi", { confirm_name: "Pages Pi", hosts: [] });
    await api(page, "DELETE", "/api/agents/pages-claude", { confirm_name: "Pages Claude", hosts: [] });
    await page.reload();
    await expect(needsSync(page)).toHaveCount(0);
    await captureScreen(page, "sandbox-agents");
    // On a narrow screen every tab is still on it.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    for (const tab of await tabs(page, "sandboxes").all()) await expect(tab).toBeInViewport({ ratio: 1 });
    await page.setViewportSize(desktop);

    // A change made in clawctl shows here while the page is open, and a sandbox
    // that needs a sync says so and links to the Hosts tab.
    const { operation } = await api(page, "POST", "/api/sandboxes/pages-gui-one/install", { host: "test-host" });
    await expect
      .poll(async () => {
        const logs = await api(page, "GET", "/api/sandboxes/pages-gui-one/logs?host=test-host");
        return logs.operations.find((each: { id: string }) => each.id === operation.id)?.status;
      }, { timeout: 120_000 })
      .toBe("succeeded");
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    cli("", "agent", "edit", "pages-agent", "--version", "0.179.0");
    await expect(needsSync(page)).toContainText("1 host");
    await captureScreen(page, "sandbox-agents-sync-needed");
    await needsSync(page).getByRole("link", { name: "Hosts tab" }).click();
    await expect(page).toHaveURL(/\/sandboxes\/pages-gui-one\/hosts\/$/);
    await expect(named(page, "sandboxes.hosts.table")).toContainText("configured");
    await openHostDetail(page, "test-host", "sandboxes");
    await expect(named(page, "hosts.table.sandboxes.table")).toContainText("Pages Agent");
    expect(await outsideBundle(page)).toEqual([]);

    // Deleting from the row: the confirmation names the hosts, a rename while it
    // is open is refused with the reason, and the new name is confirmed.
    await page.goto(`${base}/sandboxes/pages-gui-one/agents/`);
    await agentsTable(page).getByRole("button", { name: "Delete Pages Agent", exact: true }).click();
    await expect(confirmation(page)).toContainText("is installed on: test-host");
    cli("", "agent", "edit", "pages-agent", "--name", "Pages Renamed");
    await confirmation(page).getByRole("button", { name: "Delete agent" }).click();
    await expect(confirmation(page).getByRole("alert")).toContainText('must match the agent name "Pages Renamed"');
    await expect(confirmation(page)).toContainText("Delete Pages Renamed?");
    await captureScreen(page, "sandbox-agents-delete-dialog");
    expect(await outsideBundle(page)).toEqual([]);
    await confirmation(page).getByRole("button", { name: "Delete agent" }).click();
    await expect(main.getByRole("status").filter({ hasText: "Deleted agent Pages Renamed." })).toBeVisible();
    await expect(agentsTable(page)).toContainText("No agents in this sandbox.");
    await expect(addAgent(page)).toBeEnabled();
    await expect(needsSync(page)).toBeVisible();
    expect(cli("", "agent", "get")).not.toContain("pages-agent");

    // A provider page whose change is refused shows the reason in the dialog and,
    // once it is closed, the provider as it now is.
    await page.goto(`${base}/providers/pages%20gui%20key/`);
    await expect(named(page, "providers.detail.actions").getByRole("button")).toHaveText(["Replace credential", "Edit"]);
    expect(await outsideBundle(page)).toEqual([]);
    await page.getByRole("button", { name: "Edit description", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "Edit description and labels" });
    cli("", "provider", "delete", "pages gui key", "--yes");
    await edit.getByLabel("Description").fill("too late");
    await edit.getByRole("button", { name: "Save" }).click();
    await expect(edit.getByRole("alert")).toContainText("provider not found");
    await edit.getByRole("button", { name: "Cancel" }).click();
    await expect(main.getByRole("alert")).toContainText("provider not found");
    await expect(named(page, "providers.detail.summary")).toHaveCount(0);

    // Everything the pages did went over the HTTP interface, and no credential
    // reached the browser.
    const origin = new URL(base!).origin;
    for (const url of requests) {
      const { origin: asked, pathname } = new URL(url);
      expect(asked).toBe(origin);
      expect(pathname).toMatch(/^\/(api\/|_next\/|(sign-in|hosts|sandboxes|agents|providers|integrations|settings)(\/|$)|[^/]+\.txt$|$)/);
    }
    expect([await page.content(), ...(await Promise.all(bodies))].join("\n")).not.toContain(key);
    expect(outside).toEqual([]);
  } finally {
    harness("release");
  }
  for (const [sandbox, name] of [["pages-gui-one", "pages gui one"], ["pages-gui-empty", "pages gui empty"]])
    await api(page, "DELETE", `/api/sandboxes/${sandbox}`, { confirm_name: name, hosts: [], agents: [] });
});

// #1213: what another client does over HTTP appears in an open dashboard, and
// the table says what the interface says.
test("an action over HTTP appears in the open dashboard @gui-1213", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  await page.goto(`${base}/dashboard/`);
  await expect(page.locator("h1")).toHaveText("Dashboard");
  const table = page.getByRole("region", { name: "Activity" });
  const row = (what: string) =>
    table.locator("tbody tr").filter({ hasText: "dashboard gui box" }).filter({ has: page.getByRole("cell", { name: what, exact: true }) });
  await expect(row("Created")).toHaveCount(0);

  await api(page, "POST", "/api/sandboxes", { name: "dashboard gui box" });
  await expect(row("Created")).toHaveCount(1, { timeout: 15_000 });
  await expect(row("Created").getByRole("link", { name: "dashboard gui box" })).toHaveAttribute("href", "/sandboxes/dashboard-gui-box/overview/");
  const { activity } = (await api(page, "GET", "/api/activity?size=10")) as { activity: { type: string; name: string; summary: string; result: string }[] };
  const word = (value: string) => value[0].toUpperCase() + value.slice(1);
  await expect
    .poll(() => table.locator("tbody tr").evaluateAll((rows) => rows.map((each) => [...each.querySelectorAll("td")].slice(1).map((cell) => cell.textContent))))
    .toEqual(activity.map((entry) => [word(entry.type), entry.name, entry.summary, expect.stringMatching(`^${word(entry.result)}`)]));

  // Deleted, its name is no longer a link.
  await api(page, "DELETE", "/api/sandboxes/dashboard-gui-box", { confirm_name: "dashboard gui box", hosts: [], agents: [] });
  await expect(row("Deleted")).toHaveCount(1, { timeout: 15_000 });
  await expect(row("Created")).toHaveCount(1);
  await expect(table.getByRole("link", { name: "dashboard gui box" })).toHaveCount(0);
});
