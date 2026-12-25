// Agent browser acceptance. #1174: an operator creates Codex agents in sandboxes
// and gives them providers. #1175: the operator changes and deletes them. Runs in an owned host-operations fixture with the test
// host; every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { composeArgs, pickerChoices } from "./browser-fixture";
import { captureScreen } from "./screen-captures";
import { agentType, chooseProviders, createAgent, openAgent, providerChoice } from "./create-flow";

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
  await expect(page).toHaveURL(/\/sandboxes\/?$/, { timeout: 15_000 });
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
  await pickerChoices(picker).filter({ hasText: item }).click();
  await picker.getByRole("button", { name: confirm }).click();
}
const openTab = (page: Page, tab: "Overview" | "Providers" | "Settings") =>
  named(page, "agents.tab-nav.sections").getByRole("link", { name: new RegExp(`^${tab}`) }).click();
// On the agent's page they are added from a picker and marked in the table.
const addProvider = async (page: Page, name: string) => {
  await named(page, "agents.providers.add").click();
  await pick(page, "Add provider", name, "Add");
};
const defaultMark = (page: Page, name: string) => providerRow(page, name).locator('[data-i7n-name="agents.provider.default"]');
const setDefault = (page: Page, name: string) => page.getByRole("button", { name: `Set ${name} as default`, exact: true }).click();
const removeProvider = async (page: Page, name: string) => {
  await page.getByRole("button", { name: `Remove ${name}`, exact: true }).click();
  await page.getByRole("dialog", { name: new RegExp(`^Remove ${name} from `) }).getByRole("button", { name: "Remove", exact: true }).click();
};
// The create flow, on its Agent step for the sandbox.
const openCreate = async (page: Page, sandbox: string) => {
  await page.goto(`${base}/agents/`);
  await page.getByRole("button", { name: "Create agent" }).click();
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Create agent");
  await page.locator("#agent-sandbox").selectOption(sandbox);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/step=agent/);
};
const submit = (page: Page) => page.getByRole("button", { name: "Create agent and continue", exact: true }).click();

test("an operator creates Codex agents and gives them providers in the browser @agent-1174", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto(`${base}/agents/`);
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get(`${base}/api/agents`)).status()).toBe(401);
  await signIn(page);
  harness("acquire");
  try {
    for (const name of ["agent gui one", "agent gui two", "agent gui three"]) await api(page, "POST", "/api/sandboxes", { name });
    // A provider of a type Codex does not accept is not offered, and the flow
    // says what is accepted.
    await api(page, "POST", "/api/providers", { name: "gui agent router", type: "openrouter-api-key", credential: "sk-fixture-gui-router", model: "fixture/alpha" });
    await page.goto(`${base}/agents/new/?sandbox=agent-gui-three`);
    await expect(page.getByRole("group", { name: "Agent type", exact: true }).locator("label")).toHaveText(["Codex", "Pi", "CClaude Code"]);
    await createAgent(page, { name: "gui probe" });
    await expect(page.locator("main")).toContainText(
      "No provider of a type Codex accepts exists. An agent needs one to use a model. Accepted provider types: Codex (API key), Codex (ChatGPT sign-in).");
    await api(page, "DELETE", "/api/agents/gui-probe", { confirm_name: "gui probe", hosts: [] });
    await api(page, "DELETE", "/api/providers/gui%20agent%20router", { confirm_name: "gui agent router", agents: [], hosts: [] });
    await api(page, "POST", "/api/providers", { name: "gui agent sign-in", type: "codex-chatgpt", credential: harness("signin", "agent-gui"), model: "gpt-6.3-astra" });
    for (const name of ["gui agent key", "gui agent spare"])
      await api(page, "POST", "/api/providers", { name, type: "codex-api-key", credential: `sk-fixture-${name.replaceAll(" ", "-")}`, model: "gpt-6.3-astra" });
    await apply(page, "install");

    // A name and a sandbox are enough. No host is asked for.
    await page.getByRole("navigation").getByRole("link", { name: "Agents" }).click();
    await expect(page.getByText("No agents yet.")).toBeVisible();
    await openCreate(page, "agent-gui-one");
    await expect(page.getByLabel(/host/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Create agent and continue" })).toBeDisabled();
    await page.getByLabel("Name", { exact: true }).fill("Gui Reviewer");
    await page.getByLabel("Version", { exact: true }).fill("latest");
    await submit(page);
    await expect(alert(page)).toContainText("agent version must look like");
    const version = (await api(page, "GET", "/api/agent-types")).agent_types[0].default_version;
    await createAgent(page, { name: "Gui Reviewer", version, description: "made in the browser" });
    await page.getByRole("button", { name: "Finish later", exact: true }).click();
    await expect(page).toHaveURL(/\/agents\/gui-reviewer\/$/);
    await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Gui Reviewer");
    for (const value of ["Codex", "created", "No provider. The agent cannot use a model.", version, "agent gui one", "1 configured"])
      await expect(details(page)).toContainText(value);
    expect(await hostState(page)).toEqual(["configured"]);
    await captureScreen(page, "agent-overview");
    await openTab(page, "Providers");
    await expect(page).toHaveURL(/\/agents\/gui-reviewer\/providers\/$/);
    await expect(page.getByText("This agent has no provider")).toBeVisible();

    // One Codex agent in a sandbox: the type cannot be chosen, and says why.
    await openCreate(page, "agent-gui-one");
    await expect(agentType(page, "Codex")).toBeDisabled();
    await expect(named(page, "create-flow.card.step")).toContainText("already in this sandbox: Gui Reviewer");
    await captureScreen(page, "agent-create-type-unavailable", page.getByRole("group", { name: "Agent type", exact: true }));
    // A duplicate name, and a type the sandbox gains while the step is open.
    await openCreate(page, "agent-gui-two");
    await page.getByLabel("Name", { exact: true }).fill("Gui Reviewer");
    await submit(page);
    await expect(alert(page)).toContainText("already exists");
    await api(page, "POST", "/api/agents", { name: "http for gui", type: "codex", sandbox: "agent-gui-two" });
    await page.getByLabel("Name", { exact: true }).fill("gui second");
    await submit(page);
    await expect(alert(page)).toContainText('sandbox "agent gui two" already has a Codex agent');
    await expect(page).toHaveURL(/step=agent&sandbox=agent-gui-two$/);

    // Providers in the flow: the first is the default unless another is named.
    await openCreate(page, "agent-gui-three");
    await createAgent(page, { name: "gui second" });
    await chooseProviders(page, ["gui agent sign-in", "gui agent key"]);
    const row = (name: string) => providerChoice(page, name);
    // The first listed is the default until another is named.
    await expect(row("gui agent sign-in").getByRole("button")).toHaveCount(0);
    await setDefault(page, "gui agent key");
    await expect(row("gui agent sign-in").getByRole("button")).toHaveCount(1);
    await setDefault(page, "gui agent sign-in");
    await expect(row("gui agent sign-in")).toContainText("Default");
    await expect(row("gui agent sign-in").getByRole("button")).toHaveCount(0);
    await captureScreen(page, "agent-create");
    await openAgent(page);
    await expect(page).toHaveURL(/\/agents\/gui-second\/$/);
    await expect(details(page)).toContainText("configured");
    await openTab(page, "Providers");
    await expect(defaultMark(page, "gui agent sign-in")).toBeVisible();
    expect((await stored(page, "gui-second")).default_provider).toBe("gui agent sign-in");

    // Add, change the default and take off; each makes the sandbox Configured.
    await apply(page, "sync");
    await page.goto(`${base}/agents/gui-reviewer/`);
    await expect(details(page)).toContainText("1 installed");
    await openTab(page, "Providers");
    await addProvider(page, "gui agent key");
    await expect(defaultMark(page, "gui agent key")).toBeVisible();
    await expect(needsSync(page)).toBeVisible();
    await openTab(page, "Overview");
    await expect(details(page)).toContainText("1 configured");
    await openTab(page, "Providers");
    await addProvider(page, "gui agent sign-in");
    await addProvider(page, "gui agent spare");
    await apply(page, "sync");
    await setDefault(page, "gui agent sign-in");
    await expect(defaultMark(page, "gui agent sign-in")).toBeVisible();
    expect(await hostState(page)).toEqual(["configured"]);
    await captureScreen(page, "agent-providers", named(page, "agents.providers.table"));
    await apply(page, "sync");
    await removeProvider(page, "gui agent sign-in");
    await expect(providerRow(page, "gui agent sign-in")).toHaveCount(0);
    await expect(defaultMark(page, "gui agent spare")).toBeVisible();
    expect(await hostState(page)).toEqual(["configured"]);

    // Rejections show their reason: another surface may have changed a provider
    // or the agent since the page was read.
    await api(page, "POST", "/api/providers", { name: "gui agent moved", type: "codex-api-key", credential: "sk-fixture-gui-moved", model: "gpt-6.3-astra" });
    await named(page, "agents.providers.add").click();
    await expect(pickerChoices(page.getByRole("dialog", { name: "Add provider" }))).toHaveText([/gui agent sign-in/, /gui agent moved/]);
    await captureScreen(page, "agent-add-provider-dialog");
    sql("UPDATE providers SET type='openrouter-api-key' WHERE name='gui agent moved'");
    await pick(page, "Add provider", "gui agent moved", "Add");
    await expect(alert(page)).toContainText(
      'provider "gui agent moved" is of type openrouter-api-key, which a codex agent does not accept; accepted provider types: codex-api-key, codex-chatgpt');
    sql("DELETE FROM providers WHERE name='gui agent moved'");
    await apply(page, "sync");
    await expect(providerRow(page, "gui agent key")).toBeVisible();
    // Hold the page's reads so it still lists what another surface takes off.
    // A failed read would replace the refusal in the page's message, so the
    // held reads are answered with the agent as it was before.
    const held = await api(page, "GET", "/api/agents/gui-reviewer");
    await page.route("**/api/agents/gui-reviewer", (route) => (route.request().method() === "GET" ? route.fulfill({ json: held }) : route.continue()));
    await api(page, "PATCH", "/api/agents/gui-reviewer", { remove_providers: ["gui agent key"] });
    await removeProvider(page, "gui agent key");
    await expect(alert(page).filter({ hasText: "does not have provider" })).toBeVisible();
    await page.unroute("**/api/agents/gui-reviewer");
    await page.reload();
    await removeProvider(page, "gui agent spare");
    await expect(page.getByText("This agent has no provider")).toBeVisible();
    await openTab(page, "Overview");
    await expect(details(page)).toContainText("No provider. The agent cannot use a model.");

    // Same result: what the browser made reads the same over HTTP and clawctl,
    // and what they make reads the same in the browser.
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    await api(page, "PATCH", "/api/agents/gui-reviewer", { add_providers: ["gui agent key"] });
    cli("", "agent", "edit", "gui-reviewer", "--add-provider", "gui agent spare", "--default-provider", "gui agent spare");
    await openTab(page, "Providers");
    await expect(defaultMark(page, "gui agent spare")).toBeVisible();
    for (const id of ["gui-reviewer", "gui-second", "http-for-gui"]) {
      const agent = await stored(page, id);
      const printed = cli("", "agent", "describe", id);
      for (const line of [`Name: ${agent.name}`, `Identifier: ${agent.identifier}`, `Type: ${agent.type}`, `Version: ${agent.version}`,
        `Sandbox: ${agent.sandbox.name} (${agent.sandbox.identifier})`, `Default provider: ${agent.default_provider || "none"}`])
        expect(printed).toContain(line);
      await page.goto(`${base}/agents/`);
      const row = named(page, "agents.list.table").getByRole("row").filter({ has: page.getByRole("link", { name: agent.name, exact: true }) });
      for (const value of ["Codex", agent.state, agent.version, agent.sandbox.name]) await expect(row).toContainText(value);
    }
    await captureScreen(page, "agents-list");
    // What each agent type accepts, under the create page's type list, reads
    // the same as over HTTP and clawctl.
    const kinds: Record<string, string> = { "codex-chatgpt": "Codex (ChatGPT sign-in)", "codex-api-key": "Codex (API key)",
      "openrouter-api-key": "OpenRouter (API key)", "claude-api-key": "Claude (API key)" };
    const types = (await api(page, "GET", "/api/agent-types")).agent_types as { type: string; label: string; provider_types: string[] }[];
    await api(page, "POST", "/api/sandboxes", { name: "agent gui free" });
    await page.goto(`${base}/agents/new/?sandbox=agent-gui-free`);
    const typeList = page.getByRole("group", { name: "Agent type", exact: true });
    await expect(typeList.getByRole("radio")).toHaveCount(types.length);
    for (const kind of types) {
      await typeList.getByRole("radio", { name: new RegExp(`${kind.label}$`) }).check();
      await expect(typeList.locator("p")).toHaveText(`Accepted provider types: ${kind.provider_types.map((type) => kinds[type]).join(", ")}.`);
    }
    const printedTypes = cli("", "agent", "get", "--types");
    for (const kind of types) expect(printedTypes).toContain(`provider-types=${kind.provider_types.join(",")}`);
    await expect(page.getByRole("button", { name: /provider type/i })).toHaveCount(0);

    // The sandbox lists its agent, and the provider the agents that use it.
    await page.goto(`${base}/sandboxes/agent-gui-one/agents/`);
    const onSandbox = named(page, "sandboxes.agents.table").getByRole("row").filter({ hasText: "Gui Reviewer" });
    for (const value of ["Codex", "configured", "gui agent spare"]) await expect(onSandbox).toContainText(value);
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

const needsSync = (page: Page) => page.locator("main").getByRole("status").filter({ hasText: "Changes are not yet on" });
const editor = (page: Page, title: string) => page.getByRole("dialog", { name: title });
async function edit(page: Page, button: string, title: string, label: string, value: string) {
  await page.getByRole("button", { name: button, exact: true }).click();
  await editor(page, title).getByLabel(label).fill(value);
  await editor(page, title).getByRole("button", { name: "Save" }).click();
}
const confirmation = (page: Page) => page.getByRole("dialog", { name: /^Delete / });
const openDelete = (page: Page) => named(page, "agents.settings.delete").click();
const confirmDelete = (page: Page) => confirmation(page).getByRole("button", { name: /^Delete (agent|sandbox)$/ }).click();

test("an operator changes and deletes agents in the browser @agent-1175", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto(`${base}/agents/gui-change/`);
  await expect(page).toHaveURL(/\/sign-in/);
  for (const method of ["PATCH", "DELETE"]) expect((await page.request.fetch(`${base}/api/agents/gui-change`, { method, data: {} })).status()).toBe(401);
  await signIn(page);
  harness("acquire");
  try {
    const state = async () =>
      (await api(page, "GET", "/api/sandboxes/change-gui-one")).sandbox.hosts.map((host: { state: string }) => host.state);
    const run = async (kind: "install" | "sync") => {
      const { operation } = await api(page, "POST", `/api/sandboxes/change-gui-one/${kind}`, { host: "test-host" });
      await expect
        .poll(async () => {
          const logs = await api(page, "GET", "/api/sandboxes/change-gui-one/logs?host=test-host");
          return logs.operations.find((candidate: { id: string }) => candidate.id === operation.id)?.status;
        }, { timeout: 60_000 })
        .toBe("succeeded");
    };
    for (const name of ["change gui one", "change gui two"]) await api(page, "POST", "/api/sandboxes", { name });
    await api(page, "POST", "/api/providers", { name: "gui change key", type: "codex-api-key", credential: "sk-fixture-gui-change", model: "gpt-6.3-astra" });
    await api(page, "POST", "/api/agents", { name: "Gui Change", type: "codex", sandbox: "change-gui-one", providers: ["gui change key"] });
    await api(page, "POST", "/api/agents", { name: "Gui Other", type: "codex", sandbox: "change-gui-two" });
    await run("install");
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");

    await page.goto(`${base}/agents/gui-change/`);
    await expect(details(page)).toContainText("1 installed");
    await expect(needsSync(page)).toHaveCount(0);
    await openTab(page, "Settings");
    await captureScreen(page, "agent-settings", named(page, "agents.settings.danger"));

    // A rename and a description change nothing on any host.
    await edit(page, "Edit name", "Edit name", "Name", "Gui Other");
    await expect(editor(page, "Edit name").getByRole("alert")).toContainText("already exists");
    await captureScreen(page, "agent-rename-dialog");
    await editor(page, "Edit name").getByLabel("Name").fill("Gui Renamed");
    await editor(page, "Edit name").getByRole("button", { name: "Save" }).click();
    await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Gui Renamed");
    await expect(page).toHaveURL(/\/agents\/gui-change\/settings\/$/);
    await openTab(page, "Overview");
    await page.getByRole("button", { name: "Edit description", exact: true }).click();
    await captureScreen(page, "agent-description-dialog");
    await editor(page, "Edit description").getByLabel("Description").fill("changed in the browser");
    await editor(page, "Edit description").getByRole("button", { name: "Save" }).click();
    await expect(named(page, "description-card.card.root")).toContainText("changed in the browser");
    expect(await state()).toEqual(["installed"]);
    await expect(needsSync(page)).toHaveCount(0);

    // A new version needs a sync, and the page names the host and the command.
    await openTab(page, "Settings");
    await edit(page, "Edit version", "Edit version", "Version", "latest");
    await expect(editor(page, "Edit version").getByRole("alert")).toContainText("agent version must look like");
    await captureScreen(page, "agent-version-dialog");
    await editor(page, "Edit version").getByLabel("Version").fill("0.179.0");
    await editor(page, "Edit version").getByRole("button", { name: "Save" }).click();
    await expect(named(page, "agents.settings.actions")).toContainText("Currently 0.179.0.");
    await expect(needsSync(page)).toContainText("Changes are not yet on 1 host.");
    expect(await state()).toEqual(["configured"]);

    // Same result: what the browser changed reads the same elsewhere, and back.
    const printed = cli("", "agent", "describe", "gui-change");
    for (const line of ["Name: Gui Renamed", "Identifier: gui-change", "Version: 0.179.0", "Description: changed in the browser", "Host: test-host (configured)"])
      expect(printed).toContain(line);
    cli("", "agent", "edit", "gui-change", "--name", "Gui From Cli");
    await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Gui From Cli");
    await run("sync");
    await expect(needsSync(page)).toHaveCount(0);

    // The confirmation names the hosts. A change while it is open is refused,
    // shown, and asks for a fresh decision.
    await openDelete(page);
    await expect(confirmation(page)).toContainText("is installed on: test-host");
    await api(page, "PATCH", "/api/agents/gui-change", { name: "Gui Change" });
    await confirmDelete(page);
    await expect(confirmation(page).getByRole("alert")).toContainText('must match the agent name "Gui Change"');
    await expect(confirmation(page)).toContainText("Delete Gui Change?");
    expect((await stored(page, "gui-change")).name).toBe("Gui Change");
    await captureScreen(page, "agent-delete-dialog");
    await confirmDelete(page);
    await expect(page.getByText("Deleted agent Gui Change.")).toBeVisible();
    await expect(needsSync(page)).toContainText("Changes are not yet on 1 host.");
    expect(await state()).toEqual(["configured"]);
    expect((await page.request.get(`${base}/api/agents/gui-change`)).status()).toBe(404);
    expect(() => cli("", "agent", "describe", "gui-change")).toThrow(/agent not found/);
    await page.goto(`${base}/sandboxes/change-gui-one/agents/`);
    await expect(named(page, "sandboxes.agents.table")).toContainText("No agents in this sandbox.");
    await expect(page.getByText("change gui one").first()).toBeVisible();
    expect((await api(page, "GET", "/api/providers/gui%20change%20key")).provider.agents).toEqual([]);
    await run("sync");

    // On no host: changed and deleted at once, with nothing to sync.
    await page.goto(`${base}/agents/gui-other/settings/`);
    await edit(page, "Edit version", "Edit version", "Version", "2.0.0");
    await expect(named(page, "agents.settings.actions")).toContainText("Currently 2.0.0.");
    await expect(needsSync(page)).toHaveCount(0);
    await openDelete(page);
    await expect(confirmation(page)).toContainText("is not installed on any host");
    // Deleted by another client meanwhile: the reason is shown, then the page.
    cli("", "agent", "delete", "gui-other", "--yes");
    await confirmDelete(page);
    await expect(confirmation(page).getByRole("alert")).toContainText("agent not found");
    await confirmation(page).getByRole("button", { name: "Cancel" }).click();
    await expect(alert(page)).toContainText("agent not found");
    await expect(details(page)).toHaveCount(0);
    await api(page, "POST", "/api/agents", { name: "Gui Again", type: "codex", sandbox: "change-gui-two" });
    await page.goto(`${base}/agents/gui-again/settings/`);
    await openDelete(page);
    await confirmDelete(page);
    await expect(page.getByText("Deleted agent Gui Again.")).toBeVisible();
    await expect(needsSync(page)).toHaveCount(0);

    // Deleting a sandbox names its agents, and asks again if they change.
    await api(page, "POST", "/api/agents", { name: "Gui Last", type: "codex", sandbox: "change-gui-one", providers: ["gui change key"] });
    await page.goto(`${base}/sandboxes/change-gui-one/settings/`);
    await named(page, "sandboxes.button.delete").click();
    await expect(confirmation(page)).toContainText("Its agents are also deleted: Gui Last. Providers are not affected.");
    await api(page, "PATCH", "/api/agents/gui-last", { name: "Gui Final" });
    await confirmDelete(page);
    await expect(confirmation(page).getByRole("alert")).toContainText("confirm current agents: Gui Final");
    await expect(confirmation(page)).toContainText("Its agents are also deleted: Gui Final.");
    await confirmDelete(page);
    await expect(page).toHaveURL(/\/sandboxes\/$/, { timeout: 60_000 });
    expect((await page.request.get(`${base}/api/agents/gui-last`)).status()).toBe(404);
    expect((await api(page, "GET", "/api/providers/gui%20change%20key")).provider.name).toBe("gui change key");
    await page.goto(`${base}/agents/`);
    await expect(page.getByRole("link", { name: "Gui Final" })).toHaveCount(0);
  } finally {
    harness("release");
  }
  sql("DELETE FROM sandboxes WHERE identifier LIKE 'change-gui-%'; DELETE FROM providers WHERE name='gui change key'");
});

test("an operator clones an agent from the list, and neither agent changes the other @gui-1212", async ({ page }) => {
  await signIn(page);
  for (const name of ["clone gui one", "clone gui two"]) await api(page, "POST", "/api/sandboxes", { name });
  for (const name of ["gui clone key", "gui clone spare"])
    await api(page, "POST", "/api/providers", { name, type: "codex-api-key", credential: `sk-fixture-${name.replaceAll(" ", "-")}`, model: "gpt-6.3-astra" });
  await api(page, "POST", "/api/agents", {
    name: "Clone Source", type: "codex", sandbox: "clone-gui-one", version: "0.179.0", description: "made to be cloned",
    providers: ["gui clone key", "gui clone spare"], default_provider: "gui clone spare",
  });
  const source = await stored(page, "clone-source");

  const writes: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.goto(`${base}/agents/`);
  await page.getByRole("button", { name: "Clone Clone Source", exact: true }).click();
  await page.locator("#agent-sandbox").selectOption("clone-gui-two");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Name", { exact: true }).fill("Clone Copy");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(providerChoice(page, "gui clone spare")).toContainText("Default");
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Clone agent and open it", exact: true }).click();
  await expect(page).toHaveURL(/\/agents\/clone-copy\/$/);
  expect(writes).toEqual(["POST /api/agents"]);

  const settings = (agent: Record<string, unknown> & { providers: { name: string; default: boolean }[] }) => ({
    name: agent.name, type: agent.type, version: agent.version, description: agent.description,
    default_provider: agent.default_provider, providers: agent.providers.map((each) => each.name).sort(),
  });
  const copy = await stored(page, "clone-copy");
  expect(copy.identifier).not.toBe(source.identifier);
  expect(copy.sandbox.identifier).toBe("clone-gui-two");
  expect(settings(copy)).toEqual({ ...settings(source), name: "Clone Copy" });
  expect(await stored(page, "clone-source")).toEqual(source);

  await api(page, "PATCH", "/api/agents/clone-source", {
    name: "Clone Original", version: "0.180.0", description: "source changed",
    remove_providers: ["gui clone spare"], default_provider: "gui clone key",
  });
  expect(await stored(page, "clone-copy")).toEqual(copy);
  const changed = await stored(page, "clone-source");
  await api(page, "PATCH", "/api/agents/clone-copy", {
    name: "Clone Second", description: "clone changed", remove_providers: ["gui clone key"], default_provider: "gui clone spare",
  });
  expect(await stored(page, "clone-source")).toEqual(changed);

  cli("", "server", "set", base!);
  cli(password + "\n", "sign-in", "--password-stdin");
  // clawctl answers this with its usage, on stderr and with a failing status.
  const { stdout, stderr } = spawnSync(clawctl!, ["agent", "--help"], { env, encoding: "utf8" });
  const help = stdout + stderr;
  expect(help).toContain("agent create");
  expect(help).not.toMatch(/clone/i);

  await api(page, "DELETE", "/api/agents/clone-source", { confirm_name: "Clone Original", hosts: [] });
  await api(page, "DELETE", "/api/agents/clone-copy", { confirm_name: "Clone Second", hosts: [] });
  for (const name of ["clone gui one", "clone gui two"])
    await api(page, "DELETE", `/api/sandboxes/${name.replaceAll(" ", "-")}`, { confirm_name: name, hosts: [], agents: [] });
  for (const name of ["gui clone key", "gui clone spare"])
    await api(page, "DELETE", `/api/providers/${encodeURIComponent(name)}`, { confirm_name: name, agents: [], hosts: [] });
});
