// #1174 browser acceptance: an operator creates Codex agents in sandboxes and
// gives them providers. Runs in an owned host-operations fixture with the test
// host; every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { composeArgs } from "./browser-fixture";
import { captureScreen } from "./screen-captures";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
const env = { ...process.env, CLAWRIUM_CONFIG_DIR: `${process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR}-agents` };
test.skip(!base || !password || !clawctl || !project, "requires the owned authenticated browser fixture");

const harness = (...args: string[]) => execFileSync("scripts/test-host.sh", args, { encoding: "utf8" });
const sql = (statement: string) =>
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "db", "psql", "-v", "ON_ERROR_STOP=1", "-U", "clawrium", "-d", "clawrium", "-Atqc", statement], { encoding: "utf8" });
const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });

async function signIn(page: Page) {
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts\/?$/, { timeout: 15_000 });
}
async function api(page: Page, method: string, path: string, data?: unknown) {
  const response = await page.request.fetch(`${base}${path}`, { method, data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}
const stored = async (page: Page, ref: string) => (await api(page, "GET", `/api/agents/${encodeURIComponent(ref)}`)).agent;
const hostState = async (page: Page) =>
  (await api(page, "GET", "/api/sandboxes/agent-gui-one")).sandbox.hosts.map((host: { state: string }) => host.state);
// The sandbox is Installed on the test host again; only its state is changed by an agent.
async function apply(page: Page, kind: "install" | "sync") {
  const { operation } = await api(page, "POST", `/api/sandboxes/agent-gui-one/${kind}`, { host: "test-host" });
  await expect
    .poll(async () => {
      const logs = await api(page, "GET", "/api/sandboxes/agent-gui-one/logs?host=test-host");
      return logs.operations.find((candidate: { id: string }) => candidate.id === operation.id)?.status;
    }, { timeout: 60_000 })
    .toBe("succeeded");
  expect(await hostState(page)).toEqual(["installed"]);
}

const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const alert = (page: Page) => page.locator("main").getByRole("alert");
const details = (page: Page) => named(page, "agents.key-value-list.details");
const providerRow = (page: Page, name: string) => named(page, "agents.providers.table").getByRole("row").filter({ hasText: name });
async function pick(page: Page, dialog: string, item: string, confirm: string) {
  const picker = page.getByRole("dialog", { name: dialog });
  await picker.getByRole("listitem").filter({ hasText: item }).click();
  await picker.getByRole("button", { name: confirm }).click();
}
const chooseSandbox = async (page: Page, name: string) => {
  await named(page, "agents.sandbox.choose").click();
  await pick(page, "Choose the sandbox", name, "Select");
};
const chooseProvider = async (page: Page, name: string) => {
  await named(page, "agents.providers.add").click();
  await pick(page, "Add provider", name, "Add");
};
const openCreate = async (page: Page) => {
  await page.goto(`${base}/agents/`);
  await page.getByRole("button", { name: "Create agent" }).click();
  await expect(page.getByRole("heading", { name: "Create agent" })).toBeVisible();
  await expect(page.getByLabel("Type")).toHaveValue("Codex");
};
const submit = (page: Page) => named(page, "agents.create.button").click();

test("an operator creates Codex agents and gives them providers in the browser @agent-1174", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${base}/agents/`);
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get(`${base}/api/agents`)).status()).toBe(401);
  await signIn(page);
  harness("acquire");
  try {
    for (const name of ["agent gui one", "agent gui two", "agent gui three"]) await api(page, "POST", "/api/sandboxes", { name });
    await api(page, "POST", "/api/providers", { name: "gui agent sign-in", type: "codex-chatgpt", credential: '{"tokens":"fixture-agent-gui"}' });
    for (const name of ["gui agent key", "gui agent spare"])
      await api(page, "POST", "/api/providers", { name, type: "codex-api-key", credential: `sk-fixture-${name.replaceAll(" ", "-")}` });
    await apply(page, "install");

    // A name and a sandbox are enough. No host is asked for.
    await page.getByRole("link", { name: "Agents" }).click();
    await expect(page.getByText("No agents yet.")).toBeVisible();
    await openCreate(page);
    await expect(page.getByLabel(/host/i)).toHaveCount(0);
    await page.getByLabel("Name").fill("Gui Reviewer");
    await submit(page);
    await expect(alert(page)).toContainText("Choose a sandbox.");
    await chooseSandbox(page, "agent gui one");
    await page.getByLabel("Version").fill("latest");
    await submit(page);
    await expect(alert(page)).toContainText("agent version must look like");
    const version = (await api(page, "GET", "/api/agent-types")).agent_types[0].default_version;
    await page.getByLabel("Version").fill(version);
    await page.getByLabel("Description").fill("made in the browser");
    await submit(page);
    await expect(page).toHaveURL(/\/agents\/gui-reviewer\/$/);
    await expect(page.getByRole("heading", { name: "Gui Reviewer" })).toBeVisible();
    for (const value of ["gui-reviewer", "codex", version, "created (it has no provider)", "agent gui one", "1 configured"])
      await expect(details(page)).toContainText(value);
    await expect(page.getByText("This agent has no provider")).toBeVisible();
    expect(await hostState(page)).toEqual(["configured"]);
    await captureScreen(page, "agent-overview");

    // One Codex agent in a sandbox: it cannot be chosen, and the page says why.
    await openCreate(page);
    await chooseSandbox(page, "agent gui one");
    await expect(alert(page)).toContainText("agent gui one already has a Codex agent: Gui Reviewer.");
    await expect(named(page, "agents.sandbox.choose")).toHaveText("Choose sandbox");
    await captureScreen(page, "agent-create-sandbox-unavailable", alert(page));
    // A duplicate name, and a sandbox taken while the form is open.
    await chooseSandbox(page, "agent gui two");
    await page.getByLabel("Name").fill("Gui Reviewer");
    await submit(page);
    await expect(alert(page)).toContainText("already exists");
    await api(page, "POST", "/api/agents", { name: "http for gui", type: "codex", sandbox: "agent-gui-two" });
    await page.getByLabel("Name").fill("gui second");
    await submit(page);
    await expect(alert(page)).toContainText('sandbox "agent gui two" already has a Codex agent');
    await expect(page).toHaveURL(/\/agents\/new\/?$/);

    // Providers at creation: the first is the default unless another is named.
    await openCreate(page);
    await chooseSandbox(page, "agent gui three");
    await page.getByLabel("Name").fill("gui second");
    await chooseProvider(page, "gui agent key");
    await chooseProvider(page, "gui agent sign-in");
    await expect(providerRow(page, "gui agent key")).toContainText("Default");
    await providerRow(page, "gui agent sign-in").getByRole("button", { name: "Make default" }).click();
    await expect(providerRow(page, "gui agent sign-in")).toContainText("Default");
    await captureScreen(page, "agent-create");
    await submit(page);
    await expect(page).toHaveURL(/\/agents\/gui-second\/$/);
    await expect(details(page)).toContainText("configured");
    await expect(providerRow(page, "gui agent sign-in")).toContainText("Default");
    expect((await stored(page, "gui-second")).default_provider).toBe("gui agent sign-in");

    // Add, change the default and take off; each makes the sandbox Configured.
    await apply(page, "sync");
    await page.goto(`${base}/agents/gui-reviewer/`);
    await expect(details(page)).toContainText("1 installed");
    await chooseProvider(page, "gui agent key");
    await expect(providerRow(page, "gui agent key")).toContainText("Default");
    await expect(details(page)).toContainText("1 configured");
    await chooseProvider(page, "gui agent sign-in");
    await chooseProvider(page, "gui agent spare");
    await apply(page, "sync");
    await providerRow(page, "gui agent sign-in").getByRole("button", { name: "Make default" }).click();
    await expect(providerRow(page, "gui agent sign-in")).toContainText("Default");
    expect(await hostState(page)).toEqual(["configured"]);
    await captureScreen(page, "agent-providers", named(page, "agents.providers.table"));
    await apply(page, "sync");
    await providerRow(page, "gui agent sign-in").getByRole("button", { name: "Take off" }).click();
    await expect(providerRow(page, "gui agent sign-in")).toHaveCount(0);
    await expect(providerRow(page, "gui agent spare")).toContainText("Default");
    expect(await hostState(page)).toEqual(["configured"]);

    // Rejections show their reason: the accepted types are data, and another
    // surface may have changed the agent since the page was read.
    await named(page, "agents.providers.add").click();
    await expect(page.getByRole("dialog", { name: "Add provider" }).getByRole("listitem")).toHaveText([/gui agent sign-in/]);
    await captureScreen(page, "agent-add-provider-dialog");
    sql("DELETE FROM agent_type_providers WHERE provider_type='codex-chatgpt'");
    try {
      await pick(page, "Add provider", "gui agent sign-in", "Add");
      await expect(alert(page)).toContainText("which a codex agent does not accept; accepted provider types: codex-api-key");
    } finally {
      sql("INSERT INTO agent_type_providers VALUES ('codex','codex-chatgpt') ON CONFLICT DO NOTHING");
    }
    await apply(page, "sync");
    await expect(providerRow(page, "gui agent key")).toBeVisible();
    // Hold the page's reads so it still lists what another surface takes off.
    await page.route("**/api/agents/gui-reviewer", (route) => (route.request().method() === "GET" ? route.abort() : route.continue()));
    await api(page, "PATCH", "/api/agents/gui-reviewer", { remove_providers: ["gui agent key"] });
    await providerRow(page, "gui agent key").getByRole("button", { name: "Take off" }).click();
    await expect(alert(page).filter({ hasText: "does not have provider" })).toBeVisible();
    await page.unroute("**/api/agents/gui-reviewer");
    await page.reload();
    await providerRow(page, "gui agent spare").getByRole("button", { name: "Take off" }).click();
    await expect(page.getByText("This agent has no provider")).toBeVisible();
    await expect(details(page)).toContainText("created (it has no provider)");

    // Same result: what the browser made reads the same over HTTP and clawctl,
    // and what they make reads the same in the browser.
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    await api(page, "PATCH", "/api/agents/gui-reviewer", { add_providers: ["gui agent key"] });
    cli("", "agent", "edit", "gui-reviewer", "--add-provider", "gui agent spare", "--default-provider", "gui agent spare");
    await page.reload();
    await expect(providerRow(page, "gui agent spare")).toContainText("Default");
    for (const id of ["gui-reviewer", "gui-second", "http-for-gui"]) {
      const agent = await stored(page, id);
      const printed = cli("", "agent", "describe", id);
      for (const line of [`Name: ${agent.name}`, `Identifier: ${agent.identifier}`, `Type: ${agent.type}`, `Version: ${agent.version}`,
        `Sandbox: ${agent.sandbox.name} (${agent.sandbox.identifier})`, `Default provider: ${agent.default_provider || "none"}`])
        expect(printed).toContain(line);
      await page.goto(`${base}/agents/`);
      const row = named(page, "agents.list.table").getByRole("row").filter({ has: page.getByRole("link", { name: agent.name, exact: true }) });
      for (const value of [agent.type, agent.state, agent.default_provider || "None", agent.sandbox.name]) await expect(row).toContainText(value);
    }
    await expect(named(page, "agents.list.table")).toContainText("1 configured");
    await captureScreen(page, "agents-list");

    // The sandbox lists its agent, and the provider the agents that use it.
    await page.goto(`${base}/sandboxes/agent-gui-one/overview/`);
    const onSandbox = named(page, "sandboxes.agents.table").getByRole("row").filter({ hasText: "Gui Reviewer" });
    for (const value of ["codex", "configured", "gui agent spare"]) await expect(onSandbox).toContainText(value);
    await page.goto(`${base}/providers/gui%20agent%20spare/`);
    const user = named(page, "providers.agents.table").getByRole("row").filter({ hasText: "Gui Reviewer" });
    for (const value of ["agent gui one", "configured"]) await expect(user).toContainText(value);
    await user.getByRole("link", { name: "Gui Reviewer" }).click();
    await expect(page).toHaveURL(/\/agents\/gui-reviewer\/$/);
  } finally {
    harness("release");
  }
  sql("DELETE FROM sandboxes WHERE identifier LIKE 'agent-gui-%'; DELETE FROM providers WHERE name LIKE 'gui agent %'");
});
