// #1209 browser acceptance: a sandbox's page shows what it still needs. It runs
// against the exported GUI with the HTTP interface answered here, so that each
// state of a sandbox can be set up exactly. The same path against a real server
// is in agent-hosts.browser.spec.ts (@gui-1209).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { base, records, serve } from "./answered-api";

// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

const at = "2026-01-02T03:04:05Z";
type Provider = { name: string; removed?: boolean };
const agent = (name: string, ...providers: (string | Provider)[]) => ({
  name,
  identifier: name,
  type: "codex",
  state: "created",
  state_reason: "",
  default_provider: "",
  providers: providers.map((each) => (typeof each === "string" ? { name: each } : each)),
});
const host = (name: string, state: string, installed = false) => ({
  name,
  display_name: name,
  address: `${name}.test:22`,
  state,
  ...(installed ? { installed_at: at } : {}),
});

const none = "No agents yet";
const nowhere = "Not installed on any host";
const reviewer = agent("reviewer", "team key");
const cases = [
  { id: "empty", agents: [], hosts: [], done: 0, details: [none, none, nowhere] },
  { id: "one-done", agents: [agent("writer")], hosts: [], done: 1, details: ["writer", "writer has no provider", nowhere] },
  { id: "one-without", agents: [reviewer, agent("tester", "other key"), agent("writer")], hosts: [], done: 1, details: ["reviewer, tester, writer", "writer has no provider", nowhere] },
  { id: "two-without", agents: [reviewer, agent("tester"), agent("writer")], hosts: [], done: 1, details: ["reviewer, tester, writer", "tester and writer have no provider", nowhere] },
  { id: "deleted-provider", agents: [agent("writer", { name: "gone", removed: true })], hosts: [], done: 1, details: ["writer", "writer has no provider", nowhere] },
  { id: "waiting-sync", agents: [reviewer], hosts: [host("edge", "configured", true)], done: 3, details: ["reviewer", "reviewer: team key", "edge"] },
  { id: "first-failed", agents: [reviewer], hosts: [host("edge", "failed")], done: 2, details: ["reviewer", "reviewer: team key", "edge (failed)"] },
  { id: "first-running", agents: [reviewer], hosts: [host("edge", "installing")], done: 2, details: ["reviewer", "reviewer: team key", "edge (installing)"] },
  { id: "later-failed", agents: [reviewer], hosts: [host("edge", "failed", true)], done: 3, details: ["reviewer", "reviewer: team key", "edge"] },
  { id: "complete", agents: [agent("reviewer", "team key", "other key", { name: "gone", removed: true }), agent("writer", "team key")], hosts: [host("edge", "installed", true), host("build", "failed")], done: 3, details: ["reviewer, writer", "reviewer: team key, other key; writer: team key", "edge"] },
];
type Case = (typeof cases)[number];

const label = (done: number) => (done === 3 ? "Complete" : `Incomplete · ${done} of 3`);
// Which items are done follows from the details each case expects.
const marks = ({ details }: Case) => [
  details[0] !== none,
  details[1].includes(": "),
  details[2] !== nowhere && !details[2].includes("("),
];
const actions = ["Add agent", "Add provider", "Install on host"];

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const items = (page: Page) => named(page, "sandboxes.checklist.configuration").getByRole("listitem");
const sandboxFor = (each: Pick<Case, "id" | "agents" | "hosts">) => ({ ...records().sandbox, name: each.id, identifier: each.id, agents: each.agents, hosts: each.hosts });

async function expectChecklist(page: Page, each: Case) {
  await expect(items(page).locator(".ds-checklist-title")).toHaveText(["Agents", "Providers", "Hosts"]);
  await expect(items(page).locator(".ds-checklist-detail")).toHaveText(each.details);
  for (const [index, done] of marks(each).entries()) {
    const item = items(page).nth(index);
    await expect(item.getByRole("img", { name: done ? "Done" : "Not done", exact: true })).toBeVisible();
    await expect(item.getByRole("button")).toHaveCount(done ? 0 : 1);
    if (!done) await expect(item.getByRole("button", { name: actions[index], exact: true })).toHaveText(index === 2 ? "Install" : "Add");
  }
  expect(marks(each).filter(Boolean)).toHaveLength(each.done);
  for (const chip of ["sandboxes.status.panel", "sandboxes.status.summary"]) await expect(named(page, chip)).toHaveText(label(each.done));
}

async function open(page: Page, each: Pick<Case, "id" | "agents" | "hosts">, tab = "overview") {
  const state = records();
  state.sandbox = sandboxFor(each) as typeof state.sandbox;
  await serve(page, state);
  await page.goto(`${base}/sandboxes/build-tools/${tab}/`);
  return state;
}

for (const each of cases) {
  test(`the page shows what the ${each.id} sandbox needs`, async ({ page }) => {
    await open(page, each);
    await expectChecklist(page, each);
    await expect(named(page, "sandboxes.card.configuration").getByRole("heading", { name: "Sandbox configuration", exact: true })).toBeVisible();
    await expect(page.locator("body")).not.toContainText(/\ban agent\b/i);
  });
}

// Several sandboxes, one for each case, answered to the list.
async function list(page: Page, shown: () => unknown[]) {
  await serve(page, records());
  await page.route(
    (url) => url.pathname === "/api/sandboxes",
    (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ sandboxes: shown() }) }),
  );
  await page.goto(`${base}/sandboxes/`);
  return named(page, "sandboxes.list.table");
}
const rowOf = (table: Locator, id: string) => table.locator("tbody tr").filter({ has: table.page().getByRole("link", { name: id, exact: true }) });

test("the list shows each sandbox's configuration and agents, and searches and sorts them", async ({ page }) => {
  const table = await list(page, () => cases.map(sandboxFor));
  await expect(table.locator("thead th")).toHaveText(["Name", "Identifier", "Configuration", "Agents", "Hosts", "Max install count", "Created"]);
  for (const each of cases) {
    const cells = rowOf(table, each.id).locator("td");
    await expect(cells.nth(2), each.id).toHaveText(label(each.done));
    await expect(cells.nth(3), each.id).toHaveText(each.agents.map((one) => one.name).join(", ") || "none");
  }

  const states = table.locator('[data-i7n-name="sandboxes.status.configuration"]');
  const sorted = cases.map((each) => label(each.done)).sort((a, b) => Number(a.match(/\d/)?.[0] ?? 3) - Number(b.match(/\d/)?.[0] ?? 3));
  const sort = table.getByRole("button", { name: "Configuration", exact: true });
  await sort.click();
  await expect(states).toHaveText(sorted.slice(0, 10));
  await sort.click();
  await expect(states).toHaveText([...sorted].reverse().slice(0, 10));

  const search = table.getByRole("searchbox");
  for (const [text, done] of [["Incomplete · 1", 1], ["Incomplete · 2", 2]] as const) {
    await search.fill(text);
    await expect(table.locator("tbody tr")).toHaveCount(cases.filter((each) => each.done === done).length);
  }
  await search.fill("tester");
  await expect(table.locator("tbody tr")).toHaveCount(cases.filter((each) => each.agents.some((one) => one.name === "tester")).length);
});

test("the page and the list follow changes to agents, providers and hosts without a reload", async ({ page }) => {
  const empty = cases[0];
  const state = await open(page, empty);
  const reloaded = () => page.evaluate(() => !("unreloaded" in window));
  await expectChecklist(page, empty);
  await page.evaluate(() => Object.assign(window, { unreloaded: true }));
  for (const id of ["one-done", "waiting-sync", "first-failed", "deleted-provider", "complete", "empty"]) {
    const next = cases.find((each) => each.id === id)!;
    Object.assign(state.sandbox, { agents: next.agents, hosts: next.hosts });
    await expectChecklist(page, next);
  }
  expect(await reloaded()).toBe(false);

  let current: Pick<Case, "id" | "agents" | "hosts"> = empty;
  const table = await list(page, () => [sandboxFor(current)]);
  const cells = table.locator("tbody tr td");
  await expect(cells.nth(2)).toHaveText(label(0));
  await page.evaluate(() => Object.assign(window, { unreloaded: true }));
  current = { ...cases.at(-1)!, id: "empty" };
  await expect(cells.nth(2)).toHaveText("Complete");
  await expect(cells.nth(3)).toHaveText("reviewer, writer");
  expect(await reloaded()).toBe(false);
});

test("each missing item's action goes to where it is done", async ({ page }) => {
  const state = await open(page, cases[0]);
  const origin = new URL(base).origin;
  const act = async (name: string) => {
    await page.goto(`${base}/sandboxes/build-tools/overview/`);
    await items(page).getByRole("button", { name, exact: true }).click();
  };
  // With no agents, providers are chosen on the create agent page too.
  for (const name of ["Add agent", "Add provider"]) {
    await act(name);
    await expect(page).toHaveURL(`${origin}/agents/new/?sandbox=empty`);
  }
  Object.assign(state.sandbox, { identifier: "build-tools", name: "build tools" });
  await act("Add agent");
  await expect(named(page, "create-flow.card.step")).toContainText("Sandbox: build tools");
  // The first agent that has no provider.
  Object.assign(state.sandbox, { agents: [reviewer, agent("tester"), agent("writer")] });
  await act("Add provider");
  await expect(page).toHaveURL(`${origin}/agents/tester/providers/`);
  await act("Install on host");
  await expect(page).toHaveURL(`${origin}/sandboxes/build-tools/hosts/`);
});

test("a sandbox with no agent can still be installed", async ({ page }) => {
  await open(page, cases[0], "hosts");
  await page.getByRole("button", { name: "Install on host", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Install empty on a host" });
  await picker.getByRole("list", { name: "Items" }).getByRole("button").filter({ hasText: "edge" }).click();
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/sandboxes/empty/install"));
  await picker.getByRole("button", { name: "Install", exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ host: "edge" });
});

test("the configuration state is on every tab", async ({ page }) => {
  await open(page, cases[2]);
  for (const tab of ["overview", "agents", "hosts", "settings"]) {
    await page.goto(`${base}/sandboxes/build-tools/${tab}/`);
    await expect(named(page, "sandboxes.status.summary")).toHaveText(label(1));
    await expect(page.locator("body")).not.toContainText(/\ban agent\b/i);
    // The checklist is the first tab's alone.
    await expect(named(page, "sandboxes.checklist.configuration")).toHaveCount(tab === "overview" ? 1 : 0);
  }
});

test("one card holds the description and the details, and edits the description", async ({ page }) => {
  await open(page, cases.at(-1)!);
  const card = named(page, "sandboxes.card.overview");
  await expect(card.getByRole("heading", { name: "complete", exact: true })).toBeVisible();
  await expect(card).toContainText("No description yet.");
  await expect(card.locator("dt")).toHaveText(["Identifier", "User on hosts", "Agents", "Hosts", "Max install count", "Created", "SSH key"]);
  await expect(card.getByRole("link", { name: "2 agents", exact: true })).toHaveAttribute("href", "/sandboxes/complete/agents/");
  await expect(card.getByRole("link", { name: "2 hosts", exact: true })).toHaveAttribute("href", "/sandboxes/complete/hosts/");
  for (const heading of ["Description", "Details"]) await expect(page.getByText(heading, { exact: true })).toHaveCount(0);
  await expect(named(page, "description-card.card.root")).toHaveCount(0);

  await card.getByRole("button", { name: "Edit description", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit description and labels" });
  await dialog.getByLabel("Description", { exact: true }).fill("Tools for code review");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(card).toContainText("Tools for code review");
  await expect(card).not.toContainText("No description yet.");
});

test("format characters in names are shown escaped", async ({ page }) => {
  const odd = { id: "odd\u202ebox", agents: [agent("eve\u202eil")], hosts: [host("ed\u202ege", "failed")] };
  await open(page, odd);
  await expect(named(page, "sandboxes.card.overview").getByRole("heading")).toHaveText("odd\\u202ebox");
  await expect(items(page).locator(".ds-checklist-detail")).toHaveText(["eve\\u202eil", "eve\\u202eil has no provider", "ed\\u202ege (failed)"]);
  const table = await list(page, () => [sandboxFor(odd)]);
  await expect(table.locator("tbody td").nth(0)).toHaveText("odd\\u202ebox");
  await expect(table.locator("tbody td").nth(3)).toHaveText("eve\\u202eil");
});

test("the panel is beside the card, and below it in a narrow window, in both themes", async ({ page }) => {
  const long = "long".repeat(20);
  const each = { id: "wide", agents: [agent(`reviewer-${long}`), agent("writer", "team key")], hosts: [host("edge", "installing")] };
  await open(page, each);
  for (const theme of ["light", "dark"]) {
    for (const [width, height] of [[1440, 960], [1024, 768], [390, 844]]) {
      await test.step(`${theme} ${width}`, async () => {
        await page.setViewportSize({ width, height });
        await page.goto(`${base}/sandboxes/build-tools/overview/`);
        await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
        await expect(items(page)).toHaveCount(3);
        const card = (await named(page, "sandboxes.card.overview").boundingBox())!;
        const panel = (await named(page, "sandboxes.card.configuration").boundingBox())!;
        if (width === 390) expect(panel.y).toBeGreaterThanOrEqual(card.y + card.height);
        else {
          expect(panel.x).toBeGreaterThanOrEqual(card.x + card.width);
          expect(panel.width / card.width).toBeGreaterThan(0.4);
          expect(panel.width / card.width).toBeLessThan(0.55);
        }
        for (const part of await items(page).locator(".ds-checklist-detail, button").all()) {
          const box = (await part.boundingBox())!;
          expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await page.screenshot({ path: test.info().outputPath(`1209-overview-${theme}-${width}.png`), fullPage: true });
      });
    }
    await test.step(`${theme} list`, async () => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await page.goto(`${base}/sandboxes/`);
      await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await expect(named(page, "sandboxes.status.configuration")).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`1209-list-${theme}.png`) });
    });
  }
});
