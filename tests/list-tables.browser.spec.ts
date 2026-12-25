// #1208 browser acceptance: every list is a table with its actions in it. It
// runs against the exported GUI with the HTTP interface answered here, so that
// a list can be populated, empty, loading or failed to load.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { base, records, serve } from "./answered-api";

// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

const lists = [
  { section: "Sandboxes", kind: "sandboxes", action: "Create sandbox", table: "sandboxes.list.table" },
  { section: "Agents", kind: "agents", action: "Create agent", table: "agents.list.table" },
  { section: "Providers", kind: "providers", action: "Add provider", table: "providers.list.table" },
  { section: "Hosts", kind: "hosts", action: "Add host", table: "hosts.table.list" },
] as const;
type List = (typeof lists)[number];

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const content = (page: Page) => page.locator(".ds-app-page");
const box = async (locator: Locator) => (await locator.boundingBox())!;
const bottom = async (locator: Locator) => {
  const { y, height } = await box(locator);
  return y + height;
};
const style = (locator: Locator, property: "paddingTop" | "rowGap") =>
  locator.evaluate((element, name) => parseFloat(getComputedStyle(element)[name]), property);

// The one button that adds is in the table's header, on the search box's row.
async function expectInHeader(page: Page, list: List) {
  const table = named(page, list.table);
  const action = table.locator(".ds-data-table-tools").getByRole("button", { name: list.action, exact: true });
  await expect(action).toBeVisible();
  await expect(content(page).getByRole("button", { name: list.action, exact: true })).toHaveCount(1);
  const search = await box(table.locator(".ds-data-table-search"));
  const button = await box(action);
  expect(Math.abs(search.y + search.height / 2 - (button.y + button.height / 2)), list.section).toBeLessThanOrEqual(1);
}

// Nothing is between the top bar and the table but the page's own padding. The
// Sandboxes page has two views, so their tab bar comes first and the table
// follows it with no more than the space between any two parts of a page.
async function expectUnderTopBar(page: Page, list: List) {
  const table = named(page, list.table);
  const first = list.kind === "sandboxes" ? named(page, "sandboxes.tab-nav.views") : table;
  // A page with one view has no switch.
  await expect(content(page).locator('[data-i7n-component="tab-nav"]')).toHaveCount(list.kind === "sandboxes" ? 1 : 0);
  const padding = await style(content(page), "paddingTop");
  expect((await box(first)).y - (await bottom(page.locator(".ds-app-topbar"))), list.section).toBeCloseTo(padding, 0);
  if (first !== table) {
    const space = (await box(table)).y - (await bottom(first));
    expect(space).toBeGreaterThanOrEqual(0);
    expect(space).toBeLessThanOrEqual(await style(content(page), "rowGap"));
  }
}

for (const list of lists) {
  test(`${list.section}: the table is under the top bar and holds its action`, async ({ page }) => {
    const state = records();
    await serve(page, state);
    const api = `/api/${list.kind}`;
    for (const [width, height] of [[1440, 960], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const shown of ["populated", "empty", "loading", "failed"]) {
        await test.step(`${shown} ${width}`, async () => {
          state.empty.clear();
          state.gone.clear();
          state.held.clear();
          let release = () => {};
          if (shown === "empty") state.empty.add(list.kind);
          if (shown === "failed") state.gone.add(api);
          if (shown === "loading") state.held.set(api, new Promise<void>((done) => (release = done)));
          await page.goto(`${base}/${list.kind}/`);
          const table = named(page, list.table);
          // Each state is painted before its layout is measured.
          if (shown === "populated") await expect(table.locator("tbody tr")).toContainText(/edge|build tools|reviewer|team key/);
          if (shown === "empty") await expect(table.locator(".ds-data-table-empty")).toContainText(/^No .* yet\./);
          if (shown === "failed") await expect(content(page).getByRole("alert")).toBeVisible();
          if (shown === "loading") await expect(table).toBeVisible();
          if (width === 1440) await expectInHeader(page, list);
          const action = table.locator(".ds-data-table-tools").getByRole("button", { name: list.action, exact: true });
          await expect(action).toBeEnabled();
          // A failure's message is the one thing that may come before the table.
          if (shown !== "failed") await expectUnderTopBar(page, list);
          if (shown === "populated") await expect(content(page).locator('[data-i7n-component="card"]')).toHaveCount(0);
          const frame = await box(table);
          for (const part of [table.locator(".ds-data-table-search"), action]) {
            const inner = await box(part);
            expect(inner.x).toBeGreaterThanOrEqual(frame.x);
            expect(inner.x + inner.width).toBeLessThanOrEqual(frame.x + frame.width);
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          if (shown === "populated") await page.screenshot({ path: test.info().outputPath(`1208-${list.kind}-${width}.png`) });
          release();
        });
      }
    }
  });
}

test("the Sandboxes page's two views share one tab bar under the top bar", async ({ page }) => {
  await serve(page, records());
  const tabs = named(page, "sandboxes.tab-nav.views");
  await page.goto(`${base}/sandboxes/`);
  await expect(named(page, "sandboxes.list.table")).toBeVisible();
  await expect(tabs.getByRole("link")).toHaveText(["List", "Topology"]);
  await expect(tabs.getByRole("button")).toHaveCount(0);
  const onList = await box(tabs);
  const space = await style(content(page), "rowGap");
  await tabs.getByRole("link", { name: "Topology", exact: true }).click();
  await expect(page).toHaveURL(/\/sandboxes\/?\?view=topology$/);
  await expect(named(page, "sandboxes.topology.host")).toBeVisible();
  expect(await box(tabs)).toEqual(onList);
  const legend = named(page, "sandboxes.topology.legend");
  expect((await box(legend)).y - (await bottom(tabs))).toBeLessThanOrEqual(space);
  await expect(named(page, "sandboxes.list.table")).toHaveCount(0);
  // Create sandbox is in the list's table header only.
  await expect(content(page).getByRole("button", { name: "Create sandbox", exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("1210-sandboxes-topology.png") });
  await tabs.getByRole("link", { name: "List", exact: true }).click();
  await expect(named(page, "sandboxes.list.table")).toBeVisible();
  expect(await box(tabs)).toEqual(onList);
  // A sandbox's own pages and the create page do not have these two views.
  for (const path of ["new", ...["overview", "agents", "hosts", "settings"].map((tab) => `build-tools/${tab}`)]) {
    await page.goto(`${base}/sandboxes/${path}/?view=topology`);
    await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText(path === "new" ? "Create sandbox" : "build tools");
    await expect(tabs).toHaveCount(0);
    await expect(named(page, "sandboxes.topology.legend")).toHaveCount(0);
  }
});

const types = [
  { type: "codex-chatgpt", credential: "file", name: "Codex (ChatGPT sign-in)", takes: "Sign-in file", billing: "ChatGPT plan", logo: "codex" },
  { type: "codex-api-key", credential: "api-key", name: "Codex (API key)", takes: "API key", billing: "By usage", logo: "codex" },
  { type: "openrouter-api-key", credential: "api-key", name: "OpenRouter (API key)", takes: "API key", billing: "By usage", logo: "openrouter" },
  { type: "claude-api-key", credential: "api-key", name: "Claude (API key)", takes: "API key", billing: "By usage", logo: "claude" },
];
const typeTable = (page: Page) => named(page, "providers.create.types");

test("the provider to add is chosen from a table of the supported types", async ({ page }) => {
  const state = records();
  state.providerTypes = types.map(({ type, credential }) => ({ type, credential }));
  await serve(page, state);
  await page.goto(`${base}/providers/new/`);
  const rows = typeTable(page).locator("tbody tr");
  await expect(typeTable(page).locator("thead th")).toHaveText(["Provider", "Credential", "Billing", "Actions"]);
  await expect(rows).toHaveCount(types.length);
  await expect(content(page).locator('[data-i7n-component="card"]')).toHaveCount(0);
  // Every button is a row's Select or the way out.
  await expect(content(page).getByRole("button", { name: /^(Select |Cancel$)/ })).toHaveCount(types.length + 1);
  await page.screenshot({ path: test.info().outputPath("1208-provider-types.png") });
  for (const [index, each] of types.entries()) {
    await test.step(each.name, async () => {
      const row = rows.nth(index);
      // A service with no logo file is marked by a letter in the same cell.
      await expect(row.locator("td")).toHaveText([new RegExp(`${each.name.replace(/[()]/g, "\\$&")}$`), each.takes, each.billing, "Select"]);
      await expect(row.locator('[data-i7n-name="providers.create.logo"]')).toHaveAttribute("data-kind", each.logo);
      await row.getByRole("button", { name: `Select ${each.name}`, exact: true }).click();
      await expect(content(page).locator("form strong")).toHaveText(each.name);
      await expect(page.getByLabel("API key", { exact: true })).toHaveCount(each.credential === "api-key" ? 1 : 0);
      await expect(page.getByLabel("2. Upload the sign-in file")).toHaveCount(each.credential === "file" ? 1 : 0);
      // Where the sign-in file comes from is said beside its field.
      if (each.credential === "file") await expect(named(page, "providers.terminal.sign-in")).toContainText("codex login");
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(rows).toHaveCount(types.length);
    });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("a type the server does not offer cannot be selected", async ({ page }) => {
  const state = records();
  state.providerTypes = [{ type: "claude-api-key", credential: "api-key" }];
  await serve(page, state);
  let release = () => {};
  state.held.set("/api/provider-types", new Promise<void>((done) => (release = done)));
  await page.goto(`${base}/providers/new/`);
  await expect(typeTable(page)).toContainText("Loading provider types…");
  await expect(content(page).getByRole("button", { name: /^Select / })).toHaveCount(0);
  release();
  await expect(typeTable(page).locator("tbody tr")).toHaveCount(1);
  await expect(content(page).getByRole("button", { name: /^Select / })).toHaveAccessibleName("Select Claude (API key)");
  state.gone.add("/api/provider-types");
  await page.reload();
  await expect(content(page).getByRole("alert")).toContainText("Unable to load the provider types.");
  await expect(content(page).getByRole("button", { name: /^Select / })).toHaveCount(0);
});
