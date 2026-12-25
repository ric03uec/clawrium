// #1213 browser acceptance: the dashboard's cards and activity table. It runs
// against the exported GUI with the HTTP interface answered here, so that each
// kind of entry, and the empty and failed reads, can be set up exactly.
import { expect, test, type Page } from "@playwright/test";
import { base, records, serve } from "./answered-api";

// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

const totals = {
  agents: { total: 3, installed: 2 },
  hosts: { total: 2, attention: 1 },
  providers: { total: 2, valid: 1, used: 1 },
  sandboxes: { total: 4, installed: 1 },
};
// One entry, `minutes` after the start of the recorded hour.
const entry = (minutes: number, fields: Record<string, unknown>) => ({
  id: minutes + 1,
  at: new Date(Date.UTC(2026, 0, 2, 3, minutes)).toISOString(),
  type: "sandbox",
  reference: "build-tools",
  name: "build tools",
  summary: "Created",
  result: "succeeded",
  exists: true,
  log: false,
  ...fields,
});
// Newest first, as the server lists them.
const activity = () => [
  entry(30, { type: "host", reference: "edge", name: "edge", summary: "Initialized", result: "failed", reason: "the host could not be reached over SSH", operation_id: "op-1", log: true }),
  entry(29, { summary: "Installed on edge", result: "running", host: "host-1", operation_id: "op-2", log: true }),
  entry(28, { type: "provider", reference: "team key", name: "team key", summary: "Tested connection", result: "warning", reason: "the model service did not answer" }),
  entry(27, { type: "agent", reference: "reviewer", name: "reviewer", summary: "Provider team key added" }),
  entry(26, { name: "old tools", summary: "Deleted", exists: false }),
  entry(25, { type: "host", reference: "edge", name: "bidi\u202egpj", summary: "Rotated key", result: "interrupted", reason: "stopped by a\u202erestart" }),
  ...Array.from({ length: 20 }, (_, index) => entry(20 - index, { name: `filler ${20 - index}` })),
];

const table = (page: Page) => page.getByRole("region", { name: "Activity" });
const rows = (page: Page) => table(page).locator("tbody tr");
const grid = (page: Page) => page.locator('[data-i7n-name="dashboard.grid.totals"]');
const card = (page: Page, key: string) => page.locator(`[data-i7n-name="dashboard.metric.${key}"]`);
const readAgain = (page: Page) => page.waitForResponse((response) => response.url().includes("/api/activity"));

async function open(page: Page, set: (state: ReturnType<typeof records>) => void) {
  const state = records();
  set(state);
  await serve(page, state);
  await page.goto(`${base}/dashboard/`);
  return state;
}
const full = (state: ReturnType<typeof records>) => {
  state.totals = totals;
  state.activity = activity();
};

test("the cards count sandboxes, hosts and providers, each with its explanation", async ({ page }) => {
  await open(page, full);
  await expect(grid(page).locator(".ds-metric-card-title")).toHaveText(["Sandboxes", "Hosts", "Providers"]);
  await expect(grid(page)).not.toContainText("Agents");
  await expect(page.getByText("Chat location")).toHaveCount(0);
  await expect(page.getByText("Recent activity")).toHaveCount(0);
  const cards = [
    ["sandboxes", "Sandboxes", "4", "1 on a host", "What is a sandbox?", "A sandbox is a Linux user space that holds agents."],
    ["hosts", "Hosts", "2", "1 needs attention", "What is a host?", "A host is a machine Clawrium reaches over SSH."],
    ["providers", "Providers", "2", "1 used by an agent", "What is a provider?", "A provider is a credential an agent uses to reach its model"],
  ];
  for (const [key, title, value, line, button, help] of cards) {
    const one = card(page, key);
    await expect(one.getByRole("link")).toHaveCount(1);
    await expect(one.getByRole("link", { name: title, exact: true })).toHaveAttribute("href", `/${key}/`);
    expect(await one.evaluate((element) => Boolean(element.closest("a")))).toBe(false);
    await expect(one.locator(".ds-metric-card-value")).toHaveText(value);
    await expect(one.locator(".ds-metric-card-detail")).toHaveText(line);
    const ask = one.getByRole("button", { name: button, exact: true });
    const text = one.getByText(help);
    await expect(text).toBeHidden();
    await ask.click();
    await expect(text).toBeVisible();
    await ask.click();
    await expect(text).toBeHidden();
    await ask.press("Enter");
    await expect(text).toBeVisible();
    await ask.press("Space");
    await expect(text).toBeHidden();
  }
});

test("the table lists the activity newest first, with links while the object exists", async ({ page }) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/activity") asked.push(url.search);
  });
  await open(page, full);
  await expect(table(page).getByRole("columnheader")).toHaveText(["Time", "Type", "Name", "What happened", "Result"]);
  await expect(rows(page)).toHaveCount(10);
  await expect(table(page)).toContainText("Showing 1–10 of 26");
  expect(asked[0]).toBe("?size=50");

  const failed = rows(page).nth(0);
  await expect(failed.getByRole("cell").nth(1)).toHaveText("Host");
  await expect(failed.getByRole("link", { name: "edge", exact: true })).toHaveAttribute("href", "/hosts/edge/overview/");
  await expect(failed.getByRole("link", { name: "Initialized" })).toHaveAttribute("href", "/hosts/edge/logs/?operation=op-1");
  await expect(failed.getByRole("cell").nth(4)).toHaveText("Failedthe host could not be reached over SSH");
  const running = rows(page).nth(1);
  await expect(running.getByRole("link", { name: "Installed on edge" })).toHaveAttribute("href", "/sandboxes/build-tools/hosts/?host=host-1&view=details");
  await expect(running.getByRole("cell").nth(4)).toHaveText("Running");
  const warned = rows(page).nth(2);
  await expect(warned.getByRole("link")).toHaveCount(1);
  await expect(warned.getByRole("link", { name: "team key" })).toHaveAttribute("href", "/providers/team%20key/");
  await expect(warned.getByRole("cell").nth(4)).toHaveText("Warningthe model service did not answer");
  await expect(rows(page).nth(3).getByRole("link", { name: "reviewer" })).toHaveAttribute("href", "/agents/reviewer/");
  const deleted = rows(page).nth(4);
  await expect(deleted.getByRole("cell").nth(2)).toHaveText("old tools");
  await expect(deleted.getByRole("link")).toHaveCount(0);
  // Format characters are shown, not obeyed.
  await expect(rows(page).nth(5).getByRole("cell").nth(2)).toHaveText("bidi\\u202egpj");
  await expect(rows(page).nth(5).getByRole("cell").nth(4)).toHaveText("Interruptedstopped by a\\u202erestart");

  await table(page).getByRole("button", { name: "Next page" }).click();
  await table(page).getByRole("button", { name: "Next page" }).click();
  await expect(table(page)).toContainText("Page 3 of 3");
  await expect(rows(page)).toHaveCount(6);
  await expect(rows(page).last()).toContainText("filler 1");
});

test("reads that bring nothing new keep the page and the search; a new entry appears", async ({ page }) => {
  test.setTimeout(90_000);
  const state = await open(page, full);
  const search = table(page).getByRole("searchbox", { name: "Search Activity" });
  await search.fill("filler");
  await table(page).getByRole("button", { name: "Next page" }).click();
  await expect(table(page)).toContainText("Page 2 of 2");
  for (let read = 0; read < 2; read++) await readAgain(page);
  await expect(table(page)).toContainText("Page 2 of 2");
  await expect(rows(page)).toHaveCount(10);
  await expect(search).toHaveValue("filler");

  state.activity = [entry(31, { name: "filler new" }), ...state.activity];
  await expect(table(page)).toContainText("21 entries", { timeout: 15_000 });
  await expect(search).toHaveValue("filler");
  await expect(rows(page).first()).toContainText("filler new");

  // The search looks at every entry, not the page shown.
  await search.fill("filler 1");
  await expect(table(page)).toContainText("11 entries");
  await search.fill("could not be reached");
  await expect(rows(page)).toHaveCount(1);
});

test("an empty table, an empty fleet and a failed read each say so", async ({ page }) => {
  const state = await open(page, (empty) => (empty.totals = totals));
  await expect(table(page)).toContainText("No activity yet.");
  await expect(grid(page)).toBeVisible();

  state.gone.add("/api/activity");
  const alert = page.getByRole("alert").filter({ hasText: "Unable to load the dashboard." });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  state.gone.clear();
  await expect(alert).toHaveCount(0, { timeout: 15_000 });

  state.totals = records().totals;
  await expect(page.getByText("Nothing to show yet")).toBeVisible({ timeout: 15_000 });
  await expect(grid(page)).toHaveCount(0);
  await expect(table(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create sandbox", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add a host", exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/$/);
});

test("the dashboard fits both widths in both themes", async ({ page }, testInfo) => {
  await open(page, full);
  await expect(rows(page)).toHaveCount(10);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
    for (const [width, height] of [[1280, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const boxes = await Promise.all(["sandboxes", "hosts", "providers"].map(async (key) => (await card(page, key).boundingBox())!));
      // Side by side when wide, one above another when narrow.
      expect(new Set(boxes.map((box) => Math.round(width > 960 ? box.y : box.x))).size, `${theme} ${width}`).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${theme} ${width}`).toBe(0);
      await page.screenshot({ path: testInfo.outputPath(`dashboard-${theme}-${width}.png`), fullPage: true });
    }
  }
});
