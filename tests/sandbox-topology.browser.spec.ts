// #1210 browser acceptance: topology is on the Sandboxes page, the Agents list
// is about agents only and Claude Code is marked by its logo. It runs against
// the exported GUI with the HTTP interface answered here, so that each state of
// a host, sandbox and agent can be set up exactly. The same path against a real
// server is in agent-hosts.browser.spec.ts (@agent-1205).
import { expect, test, type Locator, type Page } from "@playwright/test";
import { base, records, serve } from "./answered-api";

// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

const at = "2026-01-02T03:04:05Z";
const rlo = "\u202e";

const host = (id: string, name: string, more: Record<string, unknown> = {}) => ({ id, name, address: `${id}.test:22`, readiness: "ready", actual_state: "ready", ...more });
type On = { name: string; state: string; warning?: string; installed_at?: string };
const on = (name: string, state: string, installed = state === "installed", warning?: string): On => ({
  name,
  state,
  ...(installed ? { installed_at: at } : {}),
  ...(warning ? { warning } : {}),
});
const sandbox = (name: string, ...hosts: On[]) => ({ ...records().sandbox, name, identifier: name.replaceAll(/[^a-z]+/g, "-"), hosts });
const agent = (name: string, box: string, hosts: On[], more: Record<string, unknown> = {}) => ({
  ...records().agent,
  name,
  identifier: name.replaceAll(/[^a-z]+/g, "-"),
  state: "configured",
  sandbox: { name: box, identifier: box.replaceAll(/[^a-z]+/g, "-") },
  hosts,
  ...more,
});

function fleet() {
  const state = records();
  state.lists.hosts = [
    host("h-edge", `edge${rlo}one`),
    host("h-bare", "bare", { readiness: "unreachable" }),
    host("h-idle", "idle", { readiness: "needs_attention" }),
    { name: "waiting", address: "waiting.test:22", enrollment_id: "enrollment-1", actual_state: "pending" },
    host("h-fresh", "fresh", { readiness: "unknown", actual_state: "pending" }),
  ];
  state.lists.sandboxes = [
    sandbox("build tools", on("h-edge", "installed")),
    sandbox(`edge${rlo}tools`, on("h-edge", "failed", false)),
    sandbox("new tools", on("h-edge", "installing", false)),
    sandbox("old tools", on("h-edge", "failed", true)),
    sandbox("empty box", on("h-idle", "installed")),
  ];
  state.lists.agents = [
    agent("reviewer", "build tools", [on("h-edge", "installed")]),
    agent(`wri${rlo}ter`, "build tools", [on("h-edge", "installed", true, "no answer")], { type: "claude-code" }),
    agent("broken", "build tools", [on("h-edge", "installed")], { state: "failed", type: "pi" }),
    agent("tester", `edge${rlo}tools`, [on("h-edge", "failed", false)]),
    agent("starter", "new tools", [on("h-edge", "installing", false)]),
    agent("older", "old tools", [on("h-edge", "configured", true)]),
    agent("elsewhere", "unused", []),
  ];
  return state;
}

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const content = (page: Page) => page.locator(".ds-app-page");
const cards = (page: Page) => named(page, "sandboxes.topology.host");
const card = (page: Page, name: string) => cards(page).filter({ has: page.locator(".ds-host-card-name").getByText(name, { exact: true }) });
const detail = (of: Locator, label: string) => of.locator("dt").getByText(label, { exact: true }).locator("xpath=following-sibling::dd");
const hostLight = (of: Locator) => of.locator(".ds-host-card-head .ds-status-light");
const topology = async (page: Page) => page.goto(`${base}/sandboxes/?view=topology`);
const theme = (page: Page, value: string) => page.evaluate((name) => document.documentElement.setAttribute("data-theme", name), value);

test("each host's card names its sandboxes and the agents they put there", async ({ page }) => {
  await serve(page, fleet());
  await topology(page);
  await expect(cards(page)).toHaveCount(5);
  // The bundle's own card, one for each host.
  for (const each of await cards(page).all()) {
    await expect(each).toHaveAttribute("data-i7n-component", "host-card");
    await expect(each.locator("dt")).toHaveText(["Address", "Sandboxes", "Agents"]);
  }

  const edge = card(page, "edge\\u202eone");
  await expect(edge.getByRole("link", { name: "edge\\u202eone", exact: true })).toHaveAttribute("href", "/hosts/h-edge/overview/");
  await expect(edge.locator(".ds-host-card-kind")).toHaveText("Healthy");
  await expect(hostLight(edge)).toHaveAttribute("data-light", "green");
  await expect(detail(edge, "Address")).toHaveText("h-edge.test:22");
  await expect(detail(edge, "Sandboxes")).toHaveText("build tools, edge\\u202etools (failed), new tools (installing), old tools");
  await expect(detail(edge, "Agents")).toHaveText("6");
  const expected = [
    ["reviewer", "reviewer", "green", "installed, in sandbox build tools"],
    ["wri\\u202eter", "wri-ter", "yellow", "installed with a warning, in sandbox build tools"],
    ["broken", "broken", "red", "failed, in sandbox build tools"],
    ["tester", "tester", "red", "failed, in sandbox edge\\u202etools"],
    ["starter", "starter", "yellow", "installing, in sandbox new tools"],
    ["older", "older", "yellow", "needs sync, in sandbox old tools"],
  ];
  const agents = edge.locator("a.ds-host-agent");
  await expect(agents).toHaveCount(expected.length);
  for (const [index, [name, identifier, light, title]] of expected.entries()) {
    const each = agents.nth(index);
    await expect(each.locator(":scope > span:not([data-i7n-component]):not(.ds-host-agent-kind)")).toHaveText(name);
    await expect(each).toHaveAttribute("href", `/agents/${identifier}/`);
    await expect(each.locator(".ds-status-light")).toHaveAttribute("data-light", light);
    await expect(each).toHaveAttribute("title", title);
  }
  // Names are never painted or put in a tooltip with their format characters.
  expect(await page.locator("body").innerHTML()).not.toContain(rlo);

  const idle = card(page, "idle");
  await expect(idle.locator(".ds-host-card-kind")).toHaveText("Degraded");
  await expect(detail(idle, "Sandboxes")).toHaveText("empty box");
  await expect(detail(idle, "Agents")).toHaveText("0");
  await expect(idle.locator(".ds-host-card-empty")).toHaveText("No agents in the sandboxes on this host.");

  const bare = card(page, "bare");
  await expect(bare.locator(".ds-host-card-kind")).toHaveText("Offline");
  await expect(hostLight(bare)).toHaveAttribute("data-light", "red");
  await expect(detail(bare, "Sandboxes")).toHaveText("None");
  await expect(bare.locator(".ds-host-card-empty")).toHaveText("No sandbox is installed on this host.");

  await agents.first().click();
  await expect(page).toHaveURL(/\/agents\/reviewer\/$/);
  await topology(page);
  await card(page, "bare").getByRole("link", { name: "bare", exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/h-bare\/overview\/$/);
});

test("a host in setup is shown grey, with the word the Hosts list shows", async ({ page }) => {
  await serve(page, fleet());
  await page.goto(`${base}/hosts/`);
  const words: Record<string, string> = {};
  for (const name of ["waiting", "fresh"])
    words[name] = (await named(page, "hosts.table.list").getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) }).locator("[data-state]").innerText()).trim();
  expect(words).toEqual({ waiting: "pending", fresh: "unknown" });
  await topology(page);
  await expect(named(page, "sandboxes.topology.legend").locator(":scope > span")).toHaveText(["Healthy", "Degraded", "Offline", "In setup"]);
  await expect(named(page, "sandboxes.topology.legend").locator(".ds-status-light").last()).toHaveAttribute("data-light", "gray");
  for (const [name, reference] of [["waiting", "waiting"], ["fresh", "h-fresh"]]) {
    const shown = card(page, name);
    await expect(shown.locator(".ds-host-card-kind")).toHaveText(words[name]);
    await expect(hostLight(shown)).toHaveAttribute("data-light", "gray");
    await expect(shown.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/hosts/${reference}/overview/`);
    await expect(shown.locator(".ds-host-card-empty")).toHaveText("No sandbox is installed on this host.");
  }
});

test("with no host at all Topology offers to add one", async ({ page }) => {
  const state = records();
  state.empty.add("hosts");
  await serve(page, state);
  await topology(page);
  const empty = named(page, "sandboxes.topology.empty");
  await expect(empty).toContainText("No hosts yet. Add a host to install sandboxes on it.");
  await expect(cards(page)).toHaveCount(0);
  await empty.getByRole("button", { name: "Add host", exact: true }).click();
  await expect(page).toHaveURL(/\/hosts\/?$/);
});

test("Topology says why it cannot be shown", async ({ page }) => {
  const state = records();
  state.gone.add("/api/sandboxes");
  await serve(page, state);
  await topology(page);
  await expect(content(page).getByRole("alert")).toHaveText("not found");
  await expect(cards(page)).toHaveCount(0);
});

test("Topology fits both themes and a narrow window", async ({ page }) => {
  await serve(page, fleet());
  for (const [width, height] of [[1440, 960], [390, 844]]) {
    for (const value of ["light", "dark"]) {
      await page.setViewportSize({ width, height });
      await topology(page);
      await theme(page, value);
      await expect(cards(page)).toHaveCount(5);
      // No sandbox's name is cut off.
      for (const names of await cards(page).locator("dd").all())
        expect(await names.evaluate((element) => element.scrollWidth - element.clientWidth), `${value} ${width}`).toBeLessThanOrEqual(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${value} ${width}`).toBeLessThanOrEqual(width);
      await page.screenshot({ path: test.info().outputPath(`1210-topology-${value}-${width}.png`), fullPage: true });
    }
  }
});

const listTable = (page: Page) => named(page, "agents.list.table");
const row = (page: Page, name: string) => listTable(page).getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
function agentList() {
  const state = records();
  state.lists.agents = [
    agent("reviewer", "build tools", [on("h-edge", "installed")], { created_at: "2026-03-04T15:06:00Z" }),
    agent("writer", "build tools", [], { type: "pi" }),
  ];
  return state;
}

test("the Agents list is about agents only", async ({ page }) => {
  await serve(page, agentList());
  // The old Topology address shows the list.
  for (const path of ["/agents/", "/agents/?view=topology"]) {
    await page.goto(`${base}${path}`);
    await expect(listTable(page).locator("thead th")).toHaveText(["Name", "Type", "Sandbox", "Version", "State", "Created", "Actions"]);
    await expect(row(page, "reviewer")).toBeVisible();
    await expect(content(page).locator('[data-i7n-component="tab-nav"], [data-i7n-component="card"], [data-i7n-component="host-card"]')).toHaveCount(0);
    await expect(content(page)).not.toContainText("Accepted provider types");
    await expect(content(page)).not.toContainText("Topology");
  }
  const reviewer = row(page, "reviewer");
  const created = await page.evaluate(() => new Date("2026-03-04T15:06:00Z").toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }));
  await expect(reviewer.locator("td").nth(5)).toHaveText(created.replace(/\s/g, " "));
  await expect(reviewer.getByRole("link", { name: "build tools", exact: true })).toHaveAttribute("href", "/sandboxes/build-tools/overview/");
  // Sorting and search as before.
  const names = () => listTable(page).locator("tbody tr td:first-child");
  await listTable(page).getByRole("button", { name: "Name" }).click();
  await listTable(page).getByRole("button", { name: "Name" }).click();
  await expect(names()).toHaveText(["writer", "reviewer"]);
  await listTable(page).getByRole("searchbox").fill("review");
  await expect(names()).toHaveText(["reviewer"]);
});

test("a row's Edit opens the agent's page and Delete asks first, without opening the row", async ({ page }) => {
  const state = agentList();
  // The confirmation names each host as the server displays it.
  const edge = [{ ...on("h-edge", "installed"), display_name: "edge" }];
  state.lists.agents![0].hosts = edge;
  state.lists.agents!.push(
    agent("coder", "build tools", edge, { type: "claude-code" }),
    agent("drafter", "unused", [], { type: "claude-code" }),
  );
  await serve(page, state);
  await page.goto(`${base}/agents/`);
  const actions = row(page, "reviewer").locator(".ds-row-actions [data-i7n-component='row-action']");
  await expect(actions).toHaveCount(3);
  await expect(actions.nth(0)).toHaveAccessibleName("Edit reviewer");
  await expect(actions.nth(1)).toHaveAccessibleName("Clone reviewer");
  await expect(actions.nth(2)).toHaveAccessibleName("Delete reviewer");

  const remove = page.getByRole("button", { name: "Delete writer", exact: true });
  const dialog = page.getByRole("dialog", { name: "Delete writer?" });
  await remove.click();
  await expect(dialog).toContainText("Its sandbox build tools is not installed on any host.");
  await expect(page).toHaveURL(/\/agents\/$/);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/agents\/$/);
  await expect(row(page, "writer")).toBeVisible();
  expect(state.deleted).toEqual([]);

  // Only a Claude Code agent on a host has sessions that the next sync ends.
  const ended = "The next sync also ends open Claude Code sessions in this sandbox.";
  for (const [name, installed, ends] of [["coder", true, true], ["drafter", false, false], ["reviewer", true, false]] as const) {
    await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
    const asked = page.getByRole("dialog", { name: `Delete ${name}?` });
    await expect(asked).toContainText(installed ? "is installed on:" : "is not installed on any host.");
    await expect(asked).toContainText("Its providers and sandbox are not affected.");
    await expect(asked.getByText(ended)).toHaveCount(ends ? 1 : 0);
    await asked.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(asked).toHaveCount(0);
  }

  await remove.click();
  await dialog.getByRole("button", { name: "Delete agent", exact: true }).click();
  await expect(content(page).getByRole("status").filter({ hasText: "Deleted agent writer." })).toBeVisible();
  await expect(row(page, "writer")).toHaveCount(0);
  await expect(row(page, "reviewer")).toBeVisible();
  await expect(page).toHaveURL(/\/agents\/$/);
  expect(state.deleted).toEqual([{ identifier: "writer", confirmed: { confirm_name: "writer", hosts: [] } }]);

  await page.getByRole("button", { name: "Edit reviewer", exact: true }).click();
  await expect(page).toHaveURL(/\/agents\/reviewer\/$/);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("reviewer");
});

const agentTypes = [
  { type: "codex", label: "Codex", provider_types: ["codex-api-key", "codex-chatgpt"], default_version: "1.0.0" },
  { type: "pi", label: "Pi", provider_types: ["claude-api-key", "openrouter-api-key"], default_version: "1.0.0" },
  { type: "claude-code", label: "Claude Code", provider_types: ["claude-api-key"], default_version: "1.0.0" },
];
const typeList = (page: Page) => page.getByRole("group", { name: "Agent type", exact: true });

test("the create page says once, under the whole type list, what the chosen type accepts", async ({ page }) => {
  const state = records();
  state.agentTypes = agentTypes;
  await serve(page, state);
  await page.goto(`${base}/agents/new/?sandbox=build-tools`);
  const hint = typeList(page).locator("p");
  for (const [label, accepted] of [
    ["Codex", "Codex (API key), Codex (ChatGPT sign-in)"],
    ["Pi", "Claude (API key), OpenRouter (API key)"],
    ["Claude Code", "Claude (API key)"],
    ["Codex", "Codex (API key), Codex (ChatGPT sign-in)"],
  ]) {
    await typeList(page).getByRole("radio", { name: new RegExp(`${label}$`) }).check();
    await expect(hint).toHaveCount(1);
    await expect(hint).toHaveText(`Accepted provider types: ${accepted}.`);
  }
  // After every type, and not beside any of them.
  const last = (await typeList(page).locator("label").last().boundingBox())!;
  expect((await hint.boundingBox())!.y).toBeGreaterThanOrEqual(last.y + last.height);
  await expect(typeList(page).locator("label").filter({ hasText: "API key" })).toHaveCount(0);
  // Where no provider can be offered the page still says so.
  state.agent.type = "claude-code";
  await page.goto(`${base}/agents/new/?step=providers&sandbox=build-tools&agent=reviewer`);
  await expect(content(page)).toContainText("No provider of a type Claude Code accepts exists. An agent needs one to use a model. Accepted provider types: Claude (API key).");
});

test("Claude Code is marked by its logo wherever an agent type is shown", async ({ page }) => {
  const state = records();
  state.agentTypes = agentTypes;
  const hosts = [{ name: "host-1", display_name: "edge", state: "installed", installed_at: at }];
  const trio = [
    ["claude one", "claude-one", "claude-code"],
    ["codex one", "codex-one", "codex"],
    ["pi one", "pi-one", "pi"],
  ].map(([name, identifier, type]) => ({ ...records().agent, name, identifier, type, hosts, state: "configured" }));
  state.lists.agents = trio;
  state.lists.sandboxes = [{ ...records().sandbox, agents: trio, hosts }];
  state.host.sandboxes = [{ identifier: "build-tools", name: "build tools", user: "build-tools", state: "installed", installed_at: at, agents: trio }];
  state.provider = { ...state.provider, agents: trio.map((each) => ({ ...each, sandbox: "build tools" })) } as unknown as typeof state.provider;
  await serve(page, state);
  const requested: string[] = [];
  page.on("request", (request) => requested.push(new URL(request.url()).pathname));

  // The mark is there, square as its file is, in both themes; the name is beside it.
  const claude = async (scope: Locator, label = true) => {
    const mark = scope.locator('img[data-kind="claude-code"]').first();
    await expect(mark).toHaveAttribute("src", "/agents/claude.svg");
    for (const value of ["dark", "light"]) {
      await theme(page, value);
      await expect(mark).toBeVisible();
      const shape = await mark.evaluate((image: HTMLImageElement) => [image.naturalWidth / image.naturalHeight, image.clientWidth / image.clientHeight]);
      expect(shape, value).toEqual([1, 1]);
    }
    if (label) await expect(mark.locator("xpath=..")).toContainText("Claude Code");
  };
  const logos = async (scope: Locator) => {
    for (const [kind, file] of [["codex", "openai"], ["pi", "pi"]])
      await expect(scope.locator(`img[data-kind="${kind}"]`).first()).toHaveAttribute("src", `/agents/${file}.svg`);
  };
  const visit = async (path: string, scope: () => Locator, options: { label?: boolean; others?: boolean } = {}) => {
    await test.step(path, async () => {
      await page.goto(`${base}${path}`);
      await claude(scope(), options.label ?? true);
      if (options.others ?? true) await logos(scope());
    });
  };

  await visit("/agents/", () => listTable(page));
  for (const tab of ["overview", "providers", "settings"])
    await visit(`/agents/claude-one/${tab}/`, () => named(page, "agents.detail.summary"), { others: false });
  await visit("/agents/claude-one/overview/", () => named(page, "agents.key-value-list.details"), { others: false });
  await visit("/sandboxes/build-tools/agents/", () => named(page, "sandboxes.agents.table"));
  // A link in a list with no column for the type has the mark alone.
  await visit("/sandboxes/build-tools/hosts/?host=host-1&view=details", () => named(page, "sandboxes.key-value-list.host"), { label: false });
  await visit("/hosts/host-1/sandboxes/", () => named(page, "hosts.table.sandboxes.table"), { label: false });
  await visit("/providers/team%20key/", () => named(page, "providers.agents.table"));
  await visit("/agents/new/?sandbox=build-tools", () => typeList(page));
  // On a host card the bundle also writes the type's kind beside the agent.
  await visit("/sandboxes/?view=topology", () => cards(page), { label: false });
  await expect(cards(page).locator("a.ds-host-agent").filter({ hasText: "claude one" }).locator(".ds-host-agent-kind")).toHaveText("claude-code");

  expect(requested).toContain("/agents/openai.svg");
  expect(requested).toContain("/agents/pi.svg");
  expect(requested).toContain("/agents/claude.svg");
});
