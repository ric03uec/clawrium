// #1178 browser acceptance: installing and syncing a sandbox from the pages puts
// its Codex agents on the test host and shows how that ended. Runs in its own
// host-operations fixture with the test host; every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { composeArgs, openHostDetail, pickerChoices } from "./browser-fixture";
import { captureScreen } from "./screen-captures";
import { agentType, chooseProviders, createAgent, createSandbox, openAgent } from "./create-flow";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
const env = { ...process.env, CLAWRIUM_CONFIG_DIR: `${process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR}-agent-hosts` };
test.skip(!base || !password || !clawctl || !project, "requires the owned authenticated browser fixture");

const harness = (...args: string[]) => execFileSync("scripts/test-host.sh", args, { encoding: "utf8" });
const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });
// Every file on the test host that holds the value.
const holding = (value: string) =>
  harness("exec", "sh", "-c", 'grep -rlaF -e "$1" / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev 2>/dev/null | sort || true', "sh", value)
    .split("\n").filter(Boolean);
const onHost = (command: string) => harness("exec", "sh", "-c", command).trim();
// How many model requests arrived with the credential.
async function asked(page: Page, credential: string): Promise<number> {
  const response = await page.request.get(`${harness("model-url").trim()}/requests`);
  const { requests } = await response.json();
  return requests.filter((each: { method: string; path: string; credential: string }) =>
    each.method === "POST" && each.path.endsWith("/responses") && each.credential === credential).length;
}

async function signIn(page: Page) {
  await page.context().clearCookies();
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
type Operation = { id: string; status: string; reason?: string; warning?: string; lines: string[] };
const operation = async (page: Page, sandbox: string, id: string): Promise<Operation> =>
  (await api(page, "GET", `/api/sandboxes/${sandbox}/logs?host=test-host`)).operations.find((each: Operation) => each.id === id);
async function finished(page: Page, sandbox: string, id: string, status: "succeeded" | "failed") {
  await expect.poll(async () => (await operation(page, sandbox, id))?.status, { timeout: 90_000 }).toBe(status);
  return operation(page, sandbox, id);
}

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const hostRow = (page: Page) => named(page, "sandboxes.hosts.table").getByRole("row").filter({ hasText: "test-host" });
const sandboxRow = (page: Page, name: string) =>
  named(page, "hosts.table.sandboxes.table").getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
const openHosts = (page: Page, sandbox: string) => page.goto(`${base}/sandboxes/${sandbox}/hosts/`);
// Clicks an operation button on the sandbox's Hosts tab and returns the ID the page reports.
async function start(page: Page, button: "Sync" | "Reinstall") {
  const accepted = page.waitForResponse((response) => response.request().method() === "POST" && /\/api\/sandboxes\/[^/]+\/(sync|install)$/.test(response.url()));
  await hostRow(page).getByRole("button", { name: `${button} on test-host`, exact: true }).click();
  const id: string = (await (await accepted).json()).operation.id;
  await expect(shown(page, id)).toBeVisible();
  return id;
}
// The host's card under the table, with the log of its latest operation.
const shown = (page: Page, id: string) => named(page, "sandboxes.card.host-details").and(page.locator(`[data-operation-id="${id}"]`));
const card = (page: Page) => named(page, "sandboxes.card.host-details");
const viewDetails = (page: Page) => hostRow(page).getByRole("button", { name: "View details of test-host", exact: true }).click();

test("installing and syncing a sandbox in the browser puts its agents on the host @agent-1178", async ({ page }) => {
  test.setTimeout(480_000);
  for (const kind of ["install", "sync", "uninstall"])
    expect((await page.request.post(`${base}/api/sandboxes/gui-host-one/${kind}`, { data: { host: "test-host" } })).status()).toBe(401);
  await signIn(page);
  harness("acquire");
  try {
    const key = "sk-fixture-gui-host-key";
    const signin = harness("signin", "gui-host-first");
    const nextSignin = harness("signin", "gui-host-next");
    const token: string = JSON.parse(signin).tokens.access_token;
    const nextToken: string = JSON.parse(nextSignin).tokens.access_token;
    for (const name of ["gui host one", "gui host two"]) await api(page, "POST", "/api/sandboxes", { name });
    await api(page, "POST", "/api/providers", { name: "gui host sign-in", type: "codex-chatgpt", credential: signin, model: "gpt-6.3-astra" });
    await api(page, "POST", "/api/providers", { name: "gui host key", type: "codex-api-key", credential: key, model: "gpt-6.3-astra" });
    await api(page, "POST", "/api/agents", { name: "Gui Host", type: "codex", sandbox: "gui-host-one", providers: ["gui host sign-in", "gui host key"] });
    await api(page, "POST", "/api/agents", { name: "Gui Bare", type: "codex", sandbox: "gui-host-two" });
    const noCredential = async () => {
      const content = await page.content();
      for (const value of [key, token, nextToken, "sk-fixture-gui-host-late"]) expect(content).not.toContain(value);
    };

    // Install from the host's page: the agent steps show live, the host lists
    // the sandbox with its agent, and the sandbox is Installed.
    await openHostDetail(page, "test-host", "sandboxes");
    await page.getByRole("button", { name: "Install sandbox", exact: true }).click();
    const picker = page.getByRole("dialog", { name: /^Install a sandbox on / });
    await pickerChoices(picker).filter({ hasText: "gui host one" }).click();
    await picker.getByRole("button", { name: "Install" }).click();
    const details = page.getByRole("region", { name: "Sandbox details" });
    await expect(details).toContainText("agent Gui Host: the model answered", { timeout: 90_000 });
    await expect(sandboxRow(page, "gui host one")).toContainText("installed", { timeout: 30_000 });
    await expect(sandboxRow(page, "gui host one")).toContainText("Gui Host");
    const home = "/home/claw-gui-host-one";
    expect(onHost(`${home}/.local/bin/codex --version`)).toContain("0.180.0");
    expect(holding(token)).toEqual([`${home}/.codex/auth.json`]);
    expect(holding(key)).toEqual([`${home}/.codex/providers/gui host key.json`]);
    await noCredential();

    // No provider: installed, with a warning on both pages.
    await openHosts(page, "gui-host-two");
    await page.getByRole("button", { name: "Install on host", exact: true }).click();
    const hostPicker = page.getByRole("dialog", { name: "Install gui host two on a host" });
    await pickerChoices(hostPicker).filter({ hasText: "test-host" }).click();
    await hostPicker.getByRole("button", { name: "Install" }).click();
    const warning = "agent Gui Bare has no provider and cannot reach a model";
    await expect(card(page)).toContainText(warning, { timeout: 90_000 });
    await expect(hostRow(page)).toContainText("installed · warning");
    await captureScreen(page, "sandbox-hosts-warning");
    await openHostDetail(page, "test-host", "sandboxes");
    await expect(named(page, "hosts.sandboxes.warning")).toContainText(warning);
    await expect(sandboxRow(page, "gui host two")).toContainText("Gui Bare");
    await captureScreen(page, "host-sandbox-agents");

    // A step that fails: the sandbox is Failed, the page names the agent and the
    // step and keeps the log, and the other sandbox is untouched. Retry works.
    await api(page, "PATCH", "/api/agents/gui-host", { version: "9.9.9" });
    await openHosts(page, "gui-host-one");
    await expect(hostRow(page)).toContainText("configured");
    const failed = await start(page, "Sync");
    const reason = "agent Gui Host: installing: codex 9.9.9 was not found in the package registry";
    await expect(shown(page, failed).locator('[data-result="failed"]')).toContainText("codex 9.9.9 was not found in the package registry", { timeout: 90_000 });
    await expect(hostRow(page)).toContainText("failed");
    await captureScreen(page, "sandbox-hosts-failure", shown(page, failed));
    await openHostDetail(page, "test-host", "sandboxes");
    await expect(named(page, "hosts.sandboxes.failed")).toContainText(`gui host one: ${reason}`);
    await openHosts(page, "gui-host-one");
    await viewDetails(page);
    expect((await operation(page, "gui-host-one", failed)).reason).toBe(reason);
    expect((await api(page, "GET", "/api/sandboxes/gui-host-two")).sandbox.hosts[0].state).toBe("installed");
    // Followed by its ID with clawctl.
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    const printed = cli("", "sandbox", "logs", "gui-host-one", "--host", "test-host");
    expect(printed).toContain(`${failed} failed`);
    expect(printed).toContain(reason);
    await api(page, "PATCH", "/api/agents/gui-host", { version: "0.179.0" });
    const retried = await start(page, "Reinstall");
    await finished(page, "gui-host-one", retried, "succeeded");
    await expect(hostRow(page)).toContainText("installed");
    expect(onHost(`${home}/.local/bin/codex --version`)).toContain("0.179.0");

    // Started with clawctl, followed on the page by the same ID and log. Nothing
    // changed, so it succeeds and asks the model again.
    const before = await asked(page, token);
    cli("", "sandbox", "sync", "gui-host-one", "--host", "test-host");
    expect(await asked(page, token)).toBe(before + 1);
    const fromCli = (await api(page, "GET", "/api/sandboxes/gui-host-one/logs?host=test-host")).operations[0] as Operation;
    await openHostDetail(page, "test-host", "sandboxes");
    await sandboxRow(page, "gui host one").getByRole("button", { name: "View details of gui host one", exact: true }).click();
    const followed = page.locator(`article[data-operation-id="${fromCli.id}"]`);
    await expect(followed).toContainText("succeeded");
    for (const line of fromCli.lines) await expect(followed).toContainText(line);

    // A change made while a sync runs: it finishes with what it started with,
    // the host shows Configured, and the next sync applies the change.
    await openHosts(page, "gui-host-one");
    harness("hold-model", "/responses");
    const during = await start(page, "Sync");
    harness("model-reached");
    await api(page, "PATCH", "/api/providers/gui%20host%20sign-in", { credential: nextSignin });
    harness("release-model");
    await finished(page, "gui-host-one", during, "succeeded");
    await expect(hostRow(page)).toContainText("configured");
    expect(holding(token)).toEqual([`${home}/.codex/auth.json`]);
    expect(holding(nextToken)).toEqual([]);
    await finished(page, "gui-host-one", await start(page, "Sync"), "succeeded");
    await expect(hostRow(page)).toContainText("installed");
    expect(holding(token)).toEqual([]);
    expect(holding(nextToken)).toEqual([`${home}/.codex/auth.json`]);

    // Interrupted by a server restart: Failed with the reason; retry completes.
    harness("hold-model", "/responses");
    const interrupted = await start(page, "Sync");
    harness("model-reached");
    harness("interrupt", "restart");
    harness("release-model");
    await signIn(page);
    await openHosts(page, "gui-host-one");
    await expect(hostRow(page)).toContainText("failed");
    await viewDetails(page);
    await expect(shown(page, interrupted)).toContainText("interrupted by kernel restart");
    await finished(page, "gui-host-one", await start(page, "Sync"), "succeeded");
    await expect(hostRow(page)).toContainText("installed");

    // Interrupted by a dropped connection: the same, with its own reason.
    harness("hold-model", "/responses");
    const dropped = await start(page, "Sync");
    harness("model-reached");
    harness("interrupt", "disconnect");
    await expect(shown(page, dropped)).toContainText("the connection to the host was lost", { timeout: 60_000 });
    await expect(hostRow(page)).toContainText("failed");
    harness("release-model");
    await finished(page, "gui-host-one", await start(page, "Sync"), "succeeded");
    await expect(hostRow(page)).toContainText("installed");

    // A sandbox with no agents, and one with no provider, sync as they should.
    // An agent with an API key alone, added later, is installed by the next sync.
    const lateKey = "sk-fixture-gui-host-late";
    await api(page, "POST", "/api/providers", { name: "gui host late", type: "codex-api-key", credential: lateKey, model: "gpt-6.3-astra" });
    await api(page, "POST", "/api/sandboxes", { name: "gui host three" });
    await openHosts(page, "gui-host-three");
    await page.getByRole("button", { name: "Install on host", exact: true }).click();
    const lastPicker = page.getByRole("dialog", { name: "Install gui host three on a host" });
    await pickerChoices(lastPicker).filter({ hasText: "test-host" }).click();
    await lastPicker.getByRole("button", { name: "Install" }).click();
    await expect(hostRow(page)).toContainText("installed", { timeout: 60_000 });
    const empty = await finished(page, "gui-host-three", await start(page, "Sync"), "succeeded");
    expect(empty.lines.filter((line) => line.includes("agent "))).toEqual([]);
    await openHosts(page, "gui-host-two");
    const bare = await finished(page, "gui-host-two", await start(page, "Sync"), "succeeded");
    expect(bare.warning).toBe(warning);
    await expect(card(page)).toContainText(warning);
    await api(page, "POST", "/api/agents", { name: "Gui Late", type: "codex", sandbox: "gui-host-three", providers: ["gui host late"] });
    await openHosts(page, "gui-host-three");
    await expect(hostRow(page)).toContainText("configured");
    const late = await start(page, "Sync");
    await expect(shown(page, late)).toContainText("agent Gui Late: the model answered", { timeout: 90_000 });
    await expect(hostRow(page)).toContainText("installed");
    expect(holding(lateKey)).toEqual(["/home/claw-gui-host-three/.codex/auth.json"]);

    // The sandbox lists its agent; the host's log lists the agent steps.
    await page.goto(`${base}/sandboxes/gui-host-three/agents/`);
    await expect(named(page, "sandboxes.agents.table")).toContainText("Gui Late");
    await openHostDetail(page, "test-host", "logs");
    const logged = page.locator(`[data-operation-id="${late}"]`);
    await logged.getByRole("button", { name: /^Log of Sync sandbox/ }).click();
    await expect(logged).toContainText("agent Gui Late: the model answered");

    // A removed provider and a deleted agent leave the host at the next sync.
    const provider = (await api(page, "GET", "/api/providers/gui%20host%20key")).provider;
    await api(page, "DELETE", "/api/providers/gui%20host%20key", {
      confirm_name: provider.name,
      agents: provider.agents.map((agent: { identifier: string }) => agent.identifier),
      hosts: [...new Set(provider.agents.flatMap((agent: { hosts: { name: string }[] }) => agent.hosts.map((host) => host.name)))],
    });
    await openHosts(page, "gui-host-one");
    await finished(page, "gui-host-one", await start(page, "Sync"), "succeeded");
    expect(holding(key)).toEqual([]);
    await api(page, "DELETE", "/api/agents/gui-host", { confirm_name: "Gui Host", hosts: ["test-host"] });
    await finished(page, "gui-host-one", await start(page, "Sync"), "succeeded");
    expect(holding(nextToken)).toEqual([]);
    expect(onHost(`test ! -e ${home}/.local/bin/codex && test ! -e ${home}/.codex && echo gone`)).toBe("gone");
    await noCredential();

    // Uninstall from the host's page takes the user space with it.
    await openHostDetail(page, "test-host", "sandboxes");
    await sandboxRow(page, "gui host two").getByRole("button", { name: "Uninstall gui host two", exact: true }).click();
    await page.getByRole("dialog", { name: "Uninstall gui host two from test-host?" }).getByRole("button", { name: "Uninstall" }).click();
    await expect(sandboxRow(page, "gui host two")).toHaveCount(0, { timeout: 60_000 });
    await expect.poll(() => onHost("getent passwd claw-gui-host-two || echo gone"), { timeout: 60_000 }).toBe("gone");
  } finally {
    harness("release");
  }
});

// #1204: a Codex and a Pi agent share a sandbox. Pi is created in the browser,
// installed beside Codex, fails without hiding Codex's result, and follows its
// OpenRouter and Claude providers as they change. Every credential is made up.
test("a Codex and a Pi agent in one sandbox work from the browser @agent-1204", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page);
  harness("acquire");
  try {
    const router = "sk-fixture-gui-pi-router";
    const claude = "sk-fixture-gui-pi-claude";
    const piKey = "sk-fixture-gui-pi-key";
    const codexKey = "sk-fixture-gui-mixed-codex";
    const routerNext = "sk-fixture-gui-next-router";
    const claudeNext = "sk-fixture-gui-next-claude";
    const noCredential = async () => {
      const content = await page.content();
      for (const value of [router, claude, piKey, codexKey, routerNext, claudeNext]) expect(content).not.toContain(value);
    };
    await api(page, "POST", "/api/sandboxes", { name: "gui mixed" });
    for (const [name, type, credential, model] of [
      ["gui mixed codex", "codex-api-key", codexKey, "gpt-6-sol"],
      ["gui mixed router", "openrouter-api-key", router, "fixture/alpha"],
      ["gui mixed claude", "claude-api-key", claude, "claude-fixture-opus"],
      ["gui mixed key", "codex-api-key", piKey, "gpt-6-sol"],
      ["gui mixed sign-in", "codex-chatgpt", harness("signin", "gui-mixed"), "gpt-6.3-astra"],
    ])
      await api(page, "POST", "/api/providers", { name, type, credential, model });
    await api(page, "POST", "/api/agents", { name: "Gui Mixed Codex", type: "codex", sandbox: "gui-mixed", providers: ["gui mixed codex"] });

    // Pi can be the only agent of a sandbox.
    await api(page, "POST", "/api/sandboxes", { name: "gui lone" });
    await page.goto(`${base}/agents/new/?sandbox=gui-lone`);
    await createAgent(page, { name: "Gui Lone Pi", type: "Pi" });
    await openAgent(page);
    await expect(page).toHaveURL(/\/agents\/gui-lone-pi\/$/);
    await expect(named(page, "agents.key-value-list.details")).toContainText("Pi");

    // With Codex alone the sandbox still takes a Pi agent.
    await page.goto(`${base}/sandboxes/gui-mixed/agents/`);
    await expect(named(page, "sandboxes.agents.add")).toBeEnabled();
    await named(page, "sandboxes.agents.add").click();
    // The type the sandbox has is disabled, and the first free one chosen.
    await expect(agentType(page, "Codex")).toBeDisabled();
    await expect(agentType(page, "Pi")).toBeChecked();
    await expect(page.getByRole("group", { name: "Agent type", exact: true }).locator('img[data-kind="pi"]')).toHaveAttribute("src", "/agents/pi.svg");
    await page.getByLabel("Name", { exact: true }).fill("Gui Mixed Pi");
    await captureScreen(page, "agent-create-pi");
    await createAgent(page, { name: "Gui Mixed Pi" });
    await expect(page.getByRole("checkbox", { name: /gui mixed router/ })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /gui mixed sign-in/ })).toHaveCount(0);
    await chooseProviders(page, ["gui mixed router", "gui mixed claude", "gui mixed key"], "gui mixed router");
    await openAgent(page);
    await expect(page).toHaveURL(/\/agents\/gui-mixed-pi\/$/);
    for (const value of ["Pi", "1.11.0", "configured", "gui mixed"]) await expect(named(page, "agents.key-value-list.details")).toContainText(value);

    // One agent of each type: the create page and the sandbox page say so.
    await page.goto(`${base}/agents/new/?sandbox=gui-mixed`);
    await expect(agentType(page, "Pi")).toBeDisabled();
    await expect(named(page, "create-flow.card.step")).toContainText("already in this sandbox: Gui Mixed Pi");
    await page.goto(`${base}/sandboxes/gui-mixed/agents/`);
    await expect(named(page, "sandboxes.agents.add")).toBeEnabled();

    // Both lists show each agent with its logo.
    for (const [path, table] of [["/sandboxes/gui-mixed/agents/", "sandboxes.agents.table"], ["/agents/", "agents.list.table"]]) {
      await page.goto(`${base}${path}`);
      for (const [name, type, label] of [["Gui Mixed Codex", "codex", "Codex"], ["Gui Mixed Pi", "pi", "Pi"]]) {
        const row = named(page, table).getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
        await expect(row).toContainText(label);
        await expect(row.locator(`img[data-kind="${type}"]`)).toBeVisible();
      }
    }
    await captureScreen(page, "agents-list-mixed");

    // A provider Pi does not accept is not offered. One that changes type
    // while the picker is open is refused with the reason and accepted types.
    const sql = (statement: string) =>
      execFileSync("docker", [...composeArgs(project!), "exec", "-T", "db", "psql", "-v", "ON_ERROR_STOP=1", "-U", "clawrium", "-d", "clawrium", "-Atqc", statement]);
    await api(page, "POST", "/api/providers", { name: "gui mixed moved", type: "codex-api-key", credential: "sk-fixture-gui-pi-moved", model: "gpt-6-sol" });
    await page.goto(`${base}/agents/gui-mixed-pi/providers/`);
    await named(page, "agents.providers.add").click();
    const picker = page.getByRole("dialog", { name: "Add provider" });
    await expect(picker).not.toContainText("gui mixed sign-in");
    sql("UPDATE providers SET type='codex-chatgpt' WHERE name='gui mixed moved'");
    await pickerChoices(picker).filter({ hasText: "gui mixed moved" }).click();
    await picker.getByRole("button", { name: "Add" }).click();
    await expect(page.locator("main, [role=dialog]").getByRole("alert").first()).toContainText(
      'provider "gui mixed moved" is of type codex-chatgpt, which a pi agent does not accept; accepted provider types: claude-api-key, codex-api-key, openrouter-api-key');
    sql("DELETE FROM providers WHERE name='gui mixed moved'");

    // Its providers, default and name change from its page as Codex's do.
    await page.reload();
    const providerRow = (name: string) => named(page, "agents.providers.table").getByRole("row").filter({ hasText: name });
    const defaultMark = (name: string) => providerRow(name).locator('[data-i7n-name="agents.provider.default"]');
    await page.getByRole("button", { name: "Remove gui mixed claude", exact: true }).click();
    await page.getByRole("dialog", { name: /^Remove gui mixed claude from / }).getByRole("button", { name: "Remove", exact: true }).click();
    await expect(providerRow("gui mixed claude")).toHaveCount(0);
    await named(page, "agents.providers.add").click();
    await pickerChoices(picker).filter({ hasText: "gui mixed claude" }).click();
    await picker.getByRole("button", { name: "Add" }).click();
    await expect(providerRow("gui mixed claude")).toBeVisible();
    for (const name of ["gui mixed key", "gui mixed router"]) {
      await page.getByRole("button", { name: `Set ${name} as default`, exact: true }).click();
      await expect(defaultMark(name)).toBeVisible();
    }
    await page.goto(`${base}/agents/gui-mixed-pi/settings/`);
    for (const name of ["Gui Pi Renamed", "Gui Mixed Pi"]) {
      await page.getByRole("button", { name: "Edit name", exact: true }).click();
      const renaming = page.getByRole("dialog", { name: "Edit name" });
      await renaming.getByLabel("Name").fill(name);
      await renaming.getByRole("button", { name: "Save" }).click();
      await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText(name);
    }

    // Install puts both on the host, and Pi asks its default provider.
    await openHosts(page, "gui-mixed");
    await page.getByRole("button", { name: "Install on host", exact: true }).click();
    const hostPicker = page.getByRole("dialog", { name: "Install gui mixed on a host" });
    await pickerChoices(hostPicker).filter({ hasText: "test-host" }).click();
    await hostPicker.getByRole("button", { name: "Install" }).click();
    for (const text of ["agent Gui Mixed Codex: the model answered", "agent Gui Mixed Pi: installed pi 1.11.0",
      "agent Gui Mixed Pi: requesting model fixture/alpha through provider gui mixed router", "agent Gui Mixed Pi: the model answered"])
      await expect(card(page)).toContainText(text, { timeout: 120_000 });
    await expect(hostRow(page)).toContainText("installed", { timeout: 30_000 });
    const home = "/home/claw-gui-mixed";
    const auth = `${home}/.pi/agent/auth.json`;
    expect(holding(router)).toEqual([auth]);
    expect(holding(claude)).toEqual([`${home}/.pi/agent/providers/gui mixed claude.json`]);
    expect(holding(piKey)).toEqual([`${home}/.pi/agent/providers/gui mixed key.json`]);
    await noCredential();
    await openHostDetail(page, "test-host", "sandboxes");
    for (const [name, type] of [["Gui Mixed Codex", "codex"], ["Gui Mixed Pi", "pi"]]) {
      await expect(sandboxRow(page, "gui mixed")).toContainText(name);
      await expect(sandboxRow(page, "gui mixed").locator(`img[data-kind="${type}"]`)).toBeVisible();
    }
    await captureScreen(page, "host-sandbox-agents-mixed");

    // One agent that fails does not hide the other's result.
    await api(page, "PATCH", "/api/agents/gui-mixed-pi", { version: "9.9.9" });
    await openHosts(page, "gui-mixed");
    const failed = await start(page, "Sync");
    const reason = "agent Gui Mixed Pi: installing: pi 9.9.9 was not found among its published releases";
    await expect(hostRow(page)).toContainText("failed", { timeout: 90_000 });
    await expect(shown(page, failed)).toContainText("agent Gui Mixed Codex: the model answered");
    await expect(shown(page, failed).locator('[data-result="failed"]')).toContainText("pi 9.9.9 was not found among its published releases");
    expect((await operation(page, "gui-mixed", failed)).reason).toBe(reason);
    await openHostDetail(page, "test-host", "sandboxes");
    await expect(named(page, "hosts.sandboxes.failed")).toContainText(`gui mixed: ${reason}`);
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    expect(cli("", "sandbox", "describe", "gui-mixed")).toContain(reason);
    await api(page, "PATCH", "/api/agents/gui-mixed-pi", { version: "1.11.0" });
    await openHosts(page, "gui-mixed");
    await finished(page, "gui-mixed", await start(page, "Sync"), "succeeded");

    // Replacing the credential of, updating and removing an OpenRouter and a
    // Claude provider that Pi holds: the same pages ask for the same sync.
    const syncAgain = async () => {
      await openHosts(page, "gui-mixed");
      await expect(hostRow(page)).toContainText("configured");
      await finished(page, "gui-mixed", await start(page, "Sync"), "succeeded");
      await expect(hostRow(page)).toContainText("installed");
    };
    const needsSync = page.locator('[data-i7n-name="providers.detail.needs-sync"]');
    const command = "clawctl sandbox sync gui-mixed --host test-host";
    for (const [name, next, model] of [["gui mixed router", routerNext, "fixture/gamma"], ["gui mixed claude", claudeNext, "claude-fixture-haiku"]]) {
      const address = `${base}/providers/${encodeURIComponent(name)}/`;
      await page.goto(address);
      await page.getByRole("button", { name: "Replace credential" }).click();
      const replace = page.getByRole("dialog", { name: /^Replace the credential of / });
      await replace.getByLabel("API key").fill(next);
      await replace.getByRole("button", { name: "Replace credential" }).click();
      await expect(replace).toHaveCount(0);
      await expect(needsSync).toContainText(command);
      await expect(page.locator('[data-i7n-name="providers.agents.table"]').getByRole("row").filter({ hasText: "Gui Mixed Pi" })).toContainText("configured");
      await syncAgain();
      await page.goto(address);
      await page.getByRole("button", { name: "Edit default model", exact: true }).click();
      const editing = page.getByRole("dialog", { name: "Edit default model" });
      await editing.getByLabel("Default model").fill(model);
      await editing.getByRole("button", { name: "Save", exact: true }).click();
      await expect(editing).toHaveCount(0);
      await expect(needsSync).toContainText(command);
      await syncAgain();
    }
    expect(holding(router)).toEqual([]);
    expect(holding(claude)).toEqual([]);
    expect(holding(routerNext)).toEqual([auth]);
    expect(holding(claudeNext)).toEqual([`${home}/.pi/agent/providers/gui mixed claude.json`]);
    for (const name of ["gui mixed router", "gui mixed claude"]) {
      await page.goto(`${base}/providers/${encodeURIComponent(name)}/`);
      await page.getByRole("button", { name: "Delete provider" }).click();
      const dialog = page.getByRole("dialog", { name: `Delete ${name}?` });
      await expect(dialog).toContainText("Gui Mixed Pi (sandbox gui mixed)");
      await dialog.getByRole("button", { name: "Delete provider" }).click();
      await expect(needsSync).toContainText(command);
      await page.goto(`${base}/agents/gui-mixed-pi/`);
      await expect(named(page, "agents.key-value-list.details")).toContainText(name === "gui mixed router"
        ? "provider gui mixed router was removed"
        : "providers gui mixed router, gui mixed claude were removed");
      await syncAgain();
    }
    expect(holding(routerNext)).toEqual([]);
    expect(holding(claudeNext)).toEqual([]);
    expect(holding(piKey)).toEqual([auth]);

    // A format character in a name is shown as an escape, and nowhere raw.
    await api(page, "PATCH", "/api/agents/gui-mixed-pi", { name: "Mixed\u202ePi" });
    for (const path of ["/agents/", "/agents/gui-mixed-pi/", "/sandboxes/gui-mixed/agents/"]) {
      await page.goto(`${base}${path}`);
      await expect(page.getByText("Mixed\\u202ePi").first()).toBeVisible();
      expect(await page.locator("body").innerText()).not.toContain("\u202e");
    }

    // Deleting Pi takes what it put on the host and leaves Codex.
    await page.goto(`${base}/agents/gui-mixed-pi/settings/`);
    await named(page, "agents.settings.delete").click();
    const confirmation = page.getByRole("dialog", { name: /^Delete / });
    await confirmation.getByRole("button", { name: "Delete agent" }).click();
    await expect(page).toHaveURL(/\/agents\/$/);
    await openHosts(page, "gui-mixed");
    await finished(page, "gui-mixed", await start(page, "Sync"), "succeeded");
    expect(holding(piKey)).toEqual([]);
    expect(onHost(`test ! -e ${home}/.pi && test ! -e ${home}/.local/bin/pi && test -x ${home}/.local/bin/codex && echo gone`)).toBe("gone");
    await noCredential();
  } finally {
    harness("release");
  }
});

// #1205: a Claude Code agent, alone in a sandbox and beside Codex and Pi. It is
// created in the browser, takes a Claude API key alone, and follows its
// providers as a Codex agent does. Every credential is made up.
test("a Claude Code agent works from the browser, alone and beside Codex and Pi @agent-1205", async ({ page }) => {
  test.setTimeout(480_000);
  await signIn(page);
  harness("acquire");
  try {
    // A log line that shares six characters with a credential is blanked, so
    // these share none with anything a line says.
    const claude = "zz-9f3c1e7b2a84";
    const spare = "zz-b4d8e2a6f05c";
    const codexKey = "zz-c7e1a3f9d268";
    const piKey = "zz-d2a6b8c4e913";
    const claudeNext = "zz-e5b7f1d3a096";
    const noCredential = async () => {
      const content = await page.content();
      for (const value of [claude, spare, codexKey, piKey, claudeNext]) expect(content).not.toContain(value);
    };
    for (const [name, type, credential, model] of [
      ["gui cc claude", "claude-api-key", claude, "claude-fixture-opus"],
      ["gui cc spare", "claude-api-key", spare, "claude-fixture-haiku"],
      ["gui cc codex", "codex-api-key", codexKey, "gpt-6-sol"],
      ["gui cc pi", "codex-api-key", piKey, "gpt-6-sol"],
    ])
      await api(page, "POST", "/api/providers", { name, type, credential, model });
    await api(page, "POST", "/api/sandboxes", { name: "gui trio" });

    // Created in the browser, with its logo; only Claude API keys are offered.
    await page.goto(`${base}/agents/new/?sandbox=gui-trio`);
    await agentType(page, "Claude Code").check();
    // Claude Code is marked by a letter until its logo may be used (#1210).
    const typeList = page.getByRole("group", { name: "Agent type", exact: true });
    await expect(typeList.locator('[data-kind="Claude Code"]')).toHaveText("C");
    await expect(typeList.locator('img[src="/agents/claude.svg"]')).toHaveCount(0);
    await page.getByLabel("Name", { exact: true }).fill("Gui Claude");
    await captureScreen(page, "agent-create-claude-code");
    await createAgent(page, { name: "Gui Claude" });
    await expect(page.getByRole("checkbox", { name: /gui cc spare/ })).toBeVisible();
    await expect(page.getByRole("checkbox", { name: /gui cc codex/ })).toHaveCount(0);
    await chooseProviders(page, ["gui cc claude", "gui cc spare"], "gui cc claude");
    await openAgent(page);
    await expect(page).toHaveURL(/\/agents\/gui-claude\/$/);
    for (const value of ["Claude Code", "2.1.352", "configured", "gui trio"]) await expect(named(page, "agents.key-value-list.details")).toContainText(value);
    // Read the same with clawctl and over HTTP.
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    const described = cli("", "agent", "describe", "gui-claude");
    for (const line of ["Type: claude-code", "Version: 2.1.352", "Default provider: gui cc claude"]) expect(described).toContain(line);
    expect((await api(page, "GET", "/api/agents/gui-claude")).agent).toMatchObject({ type: "claude-code", version: "2.1.352", default_provider: "gui cc claude" });

    // Alone in the sandbox, it is installed and asks its default provider.
    await openHosts(page, "gui-trio");
    await page.getByRole("button", { name: "Install on host", exact: true }).click();
    const hostPicker = page.getByRole("dialog", { name: "Install gui trio on a host" });
    await pickerChoices(hostPicker).filter({ hasText: "test-host" }).click();
    await hostPicker.getByRole("button", { name: "Install" }).click();
    for (const text of ["agent Gui Claude: installed claude 2.1.352", "agent Gui Claude: requesting model claude-fixture-opus through provider gui cc claude", "agent Gui Claude: the model answered"])
      await expect(card(page)).toContainText(text, { timeout: 120_000 });
    await expect(hostRow(page)).toContainText("installed", { timeout: 30_000 });
    const home = "/home/claw-gui-trio";
    const auth = `${home}/.claude/clawrium/api-key`;
    expect(holding(claude)).toEqual([auth]);
    expect(holding(spare)).toEqual([`${home}/.claude/clawrium/providers/gui cc spare.key`]);
    await noCredential();

    // Codex and Pi join it; each list shows all three with their logos.
    await api(page, "POST", "/api/agents", { name: "Gui Trio Codex", type: "codex", sandbox: "gui-trio", providers: ["gui cc codex"] });
    await page.goto(`${base}/sandboxes/gui-trio/agents/`);
    await expect(named(page, "sandboxes.agents.add")).toBeEnabled();
    await api(page, "POST", "/api/agents", { name: "Gui Trio Pi", type: "pi", sandbox: "gui-trio", providers: ["gui cc pi"] });
    await page.reload();
    await expect(named(page, "sandboxes.agents.add")).toBeDisabled();
    await expect(page.getByText("This sandbox already has a Codex, a Pi and a Claude Code agent.", { exact: true })).toBeVisible();
    for (const [path, table] of [["/sandboxes/gui-trio/agents/", "sandboxes.agents.table"], ["/agents/", "agents.list.table"]]) {
      await page.goto(`${base}${path}`);
      for (const [name, type, label] of [["Gui Claude", "claude-code", "Claude Code"], ["Gui Trio Codex", "codex", "Codex"], ["Gui Trio Pi", "pi", "Pi"]]) {
        const row = named(page, table).getByRole("row").filter({ has: page.getByRole("link", { name, exact: true }) });
        await expect(row).toContainText(label);
        await expect(row.locator(type === "claude-code" ? '[data-kind="Claude Code"]' : `img[data-kind="${type}"]`)).toBeVisible();
      }
    }
    await captureScreen(page, "agents-list-trio");

    // Topology (#1210): the test host's card names the sandbox installed on it
    // and the agents it put there, each with its state on that host.
    await page.goto(`${base}/sandboxes/?view=topology`);
    const hostCard = named(page, "sandboxes.topology.host").filter({ has: page.getByRole("link", { name: "test-host", exact: true }) });
    await expect(hostCard.locator("dt").filter({ hasText: "Sandboxes" }).locator("+ dd")).toHaveText("gui trio");
    await expect(hostCard.locator("a.ds-host-agent")).toHaveCount(3);
    for (const [name, id] of [["Gui Claude", "gui-claude"], ["Gui Trio Codex", "gui-trio-codex"], ["Gui Trio Pi", "gui-trio-pi"]]) {
      const agent = hostCard.locator("a.ds-host-agent").filter({ hasText: name });
      await expect(agent).toHaveAttribute("href", `/agents/${id}/`);
      await expect(agent).toHaveAttribute("title", "needs sync, in sandbox gui trio");
    }

    // One that fails names itself next to the host and hides nobody else.
    await api(page, "PATCH", "/api/agents/gui-claude", { version: "9.9.9" });
    await openHosts(page, "gui-trio");
    const failed = await start(page, "Sync");
    const reason = "agent Gui Claude: installing: claude 9.9.9 was not found among its published releases";
    await expect(hostRow(page)).toContainText("failed", { timeout: 90_000 });
    for (const other of ["Gui Trio Codex", "Gui Trio Pi"]) await expect(shown(page, failed)).toContainText(`agent ${other}: the model answered`);
    await expect(shown(page, failed).locator('[data-result="failed"]')).toContainText("claude 9.9.9 was not found among its published releases");
    expect((await operation(page, "gui-trio", failed)).reason).toBe(reason);
    await openHostDetail(page, "test-host", "sandboxes");
    await expect(named(page, "hosts.sandboxes.failed")).toContainText(`gui trio: ${reason}`);
    expect(cli("", "sandbox", "describe", "gui-trio")).toContain(reason);
    await api(page, "PATCH", "/api/agents/gui-claude", { version: "2.1.352" });
    await openHosts(page, "gui-trio");
    await finished(page, "gui-trio", await start(page, "Sync"), "succeeded");

    // Replacing the credential of, updating and removing its Claude provider:
    // the pages ask for the same sync as for a Codex agent's provider.
    const syncAgain = async () => {
      await openHosts(page, "gui-trio");
      await expect(hostRow(page)).toContainText("configured");
      await finished(page, "gui-trio", await start(page, "Sync"), "succeeded");
      await expect(hostRow(page)).toContainText("installed");
    };
    const needsSync = page.locator('[data-i7n-name="providers.detail.needs-sync"]');
    const command = "clawctl sandbox sync gui-trio --host test-host";
    const address = `${base}/providers/${encodeURIComponent("gui cc claude")}/`;
    await page.goto(address);
    await page.getByRole("button", { name: "Replace credential" }).click();
    const replace = page.getByRole("dialog", { name: /^Replace the credential of / });
    await replace.getByLabel("API key").fill(claudeNext);
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace).toHaveCount(0);
    await expect(needsSync).toContainText(command);
    await expect(page.locator('[data-i7n-name="providers.agents.table"]').getByRole("row").filter({ hasText: "Gui Claude" })).toContainText("configured");
    await syncAgain();
    await page.goto(address);
    await page.getByRole("button", { name: "Edit default model", exact: true }).click();
    const editing = page.getByRole("dialog", { name: "Edit default model" });
    await editing.getByLabel("Default model").fill("claude-fixture-sonnet");
    await editing.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    await expect(needsSync).toContainText(command);
    await syncAgain();
    expect(holding(claude)).toEqual([]);
    expect(holding(claudeNext)).toEqual([auth]);
    await page.goto(address);
    await page.getByRole("button", { name: "Delete provider" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete gui cc claude?" });
    await expect(dialog).toContainText("Gui Claude (sandbox gui trio)");
    await dialog.getByRole("button", { name: "Delete provider" }).click();
    await expect(needsSync).toContainText(command);
    await page.goto(`${base}/agents/gui-claude/`);
    await expect(named(page, "agents.key-value-list.details")).toContainText("provider gui cc claude was removed");
    await syncAgain();
    expect(holding(claudeNext)).toEqual([]);
    expect(onHost(`cat ${auth}`)).toBe(spare);

    // A format character in a name is shown as an escape, and nowhere raw.
    await api(page, "PATCH", "/api/agents/gui-claude", { name: "Claude\u202eGui" });
    for (const path of ["/agents/", "/agents/gui-claude/", "/sandboxes/gui-trio/agents/"]) {
      await page.goto(`${base}${path}`);
      await expect(page.getByText("Claude\\u202eGui").first()).toBeVisible();
      expect(await page.locator("body").innerText()).not.toContain("\u202e");
    }

    // Deleting it takes what it put on the host and leaves the others.
    await page.goto(`${base}/agents/gui-claude/settings/`);
    await named(page, "agents.settings.delete").click();
    await page.getByRole("dialog", { name: /^Delete / }).getByRole("button", { name: "Delete agent" }).click();
    await expect(page).toHaveURL(/\/agents\/$/);
    await openHosts(page, "gui-trio");
    await finished(page, "gui-trio", await start(page, "Sync"), "succeeded");
    expect(holding(spare)).toEqual([]);
    expect(onHost(`test ! -e ${home}/.claude && test ! -e ${home}/.claude.json && test ! -e ${home}/.local/bin/claude && test -x ${home}/.local/bin/codex && test -x ${home}/.local/bin/pi && echo gone`)).toBe("gone");
    await noCredential();
  } finally {
    harness("release");
  }
});

// #1209: the checklist's own actions take an empty sandbox to a complete one.
test("a sandbox is completed by following its checklist @gui-1209", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  harness("acquire");
  try {
    await api(page, "POST", "/api/sandboxes", { name: "gui needs" });
    await api(page, "POST", "/api/providers", { name: "gui needs key", type: "codex-api-key", credential: "sk-fixture-gui-needs", model: "gpt-6.3-astra" });
    const overview = `${base}/sandboxes/gui-needs/overview/`;
    const state = named(page, "sandboxes.status.panel");
    const action = (name: string) => named(page, "sandboxes.checklist.configuration").getByRole("button", { name, exact: true });
    const done = () => named(page, "sandboxes.checklist.configuration").getByRole("img", { name: "Done", exact: true });

    await page.goto(overview);
    await expect(state).toHaveText("Incomplete · 0 of 3");
    await action("Add agent").click();
    await expect(named(page, "create-flow.card.step")).toContainText("Sandbox: gui needs");
    await createAgent(page, { name: "Gui Needs" });
    await page.getByRole("button", { name: "Finish later", exact: true }).click();
    await expect(page).toHaveURL(/\/agents\/gui-needs\/$/);

    await page.goto(overview);
    await expect(state).toHaveText("Incomplete · 1 of 3");
    await expect(done()).toHaveCount(1);
    await action("Add provider").click();
    await expect(page).toHaveURL(/\/agents\/gui-needs\/providers\/$/);
    await page.getByRole("button", { name: "Add provider", exact: true }).click();
    const providers = page.getByRole("dialog", { name: "Add provider" });
    await pickerChoices(providers).filter({ hasText: "gui needs key" }).click();
    await providers.getByRole("button", { name: "Add", exact: true }).click();
    await expect(providers).toBeHidden();

    await page.goto(overview);
    await expect(state).toHaveText("Incomplete · 2 of 3");
    await action("Install on host").click();
    await expect(page).toHaveURL(/\/sandboxes\/gui-needs\/hosts\/$/);
    await page.getByRole("button", { name: "Install on host", exact: true }).click();
    const hosts = page.getByRole("dialog", { name: "Install gui needs on a host" });
    await pickerChoices(hosts).filter({ hasText: "test-host" }).click();
    await hosts.getByRole("button", { name: "Install", exact: true }).click();
    await expect(hostRow(page)).toContainText("installed", { timeout: 90_000 });
    await expect(named(page, "sandboxes.status.summary")).toHaveText("Complete");

    await page.goto(overview);
    await expect(state).toHaveText("Complete");
    await expect(done()).toHaveCount(3);
    await expect(named(page, "sandboxes.checklist.configuration").getByRole("button")).toHaveCount(0);
    await page.goto(`${base}/sandboxes/`);
    const row = named(page, "sandboxes.list.table").getByRole("row").filter({ has: page.getByRole("link", { name: "gui needs", exact: true }) });
    await expect(row).toContainText("Complete");
    await expect(row).toContainText("Gui Needs");
  } finally {
    harness("release");
  }
});

// #1211: the whole guided flow against the real server and test host.
test("a sandbox goes from nothing to installed in one guided flow @gui-1211", async ({ page }) => {
  test.setTimeout(300_000);
  await signIn(page);
  harness("acquire");
  try {
    await api(page, "POST", "/api/providers", { name: "gui flow key", type: "codex-api-key", credential: "sk-fixture-gui-flow", model: "gpt-6.3-astra" });
    await page.getByRole("button", { name: "Create sandbox", exact: true }).click();
    await createSandbox(page, "gui flow");
    await createAgent(page, { name: "Gui Flow", description: "made by the flow" });
    await chooseProviders(page, ["gui flow key"]);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("button", { name: "Install on a host", exact: true }).click();
    const hosts = page.getByRole("dialog", { name: "Install gui flow on a host" });
    await pickerChoices(hosts).filter({ hasText: "test-host" }).click();
    await hosts.getByRole("button", { name: "Install", exact: true }).click();
    // The install's log is shown in the step as it runs.
    const step = named(page, "create-flow.card.step");
    await expect(step).toContainText("install operation log");
    await expect(step).toContainText("agent Gui Flow: the model answered", { timeout: 120_000 });
    await expect(page.getByRole("button", { name: "Done — open the sandbox", exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("navigation", { name: "Progress" }).locator(".ds-step-indicator-label")).toHaveText(
      ["Sandbox (Done)", "Agent (Done)", "Providers (Done)", "Host (Done)"]);
    await page.getByRole("button", { name: "Done — open the sandbox", exact: true }).click();
    await expect(page).toHaveURL(/\/sandboxes\/gui-flow\/overview\/$/);
    await expect(named(page, "sandboxes.status.panel")).toHaveText("Complete");

    // The same result over HTTP and clawctl.
    const { sandbox } = await api(page, "GET", "/api/sandboxes/gui-flow");
    expect(sandbox.hosts.map((host: { name: string; state: string }) => host.state)).toEqual(["installed"]);
    expect((await api(page, "GET", "/api/agents/gui-flow")).agent).toMatchObject({
      name: "Gui Flow", type: "codex", description: "made by the flow", state: "configured", default_provider: "gui flow key", sandbox: { identifier: "gui-flow" },
    });
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    const described = cli("", "agent", "describe", "gui-flow");
    for (const line of ["Name: Gui Flow", "Type: codex", "Description: made by the flow", "Sandbox: gui flow (gui-flow)", "Default provider: gui flow key", "Host: test-host (installed)"])
      expect(described).toContain(line);
    expect(cli("", "sandbox", "describe", "gui-flow")).toContain("test-host");
  } finally {
    harness("release");
  }
  await api(page, "DELETE", "/api/sandboxes/gui-flow", { confirm_name: "gui flow", hosts: [], agents: ["Gui Flow"] });
  await api(page, "DELETE", "/api/providers/gui%20flow%20key", { confirm_name: "gui flow key", agents: [], hosts: [] });
});
