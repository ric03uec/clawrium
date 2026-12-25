// Provider browser acceptance. #1173: an operator adds Codex providers. #1176:
// the operator updates them. #1177: the operator removes one. Runs in an owned host-operations fixture; the model
// service is the shared stand-in and every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeArgs } from "./browser-fixture";
import { captureScreen } from "./screen-captures";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
const env = { ...process.env, CLAWRIUM_CONFIG_DIR: `${process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR}-providers` };
const tag = "@provider-1173";
test.skip(!base || !password || !clawctl || !project, "requires the owned authenticated browser fixture");

const secret = (kind: string) => `fixture-gui-${kind}-${randomBytes(8).toString("hex")}`;
const compose = (...args: string[]) => execFileSync("docker", [...composeArgs(project!), ...args], { encoding: "utf8" });
let modelURL = "";
async function model(page: Page, credential: string) {
  modelURL ||= "http://" + compose("port", "model-service", "9000").trim();
  const body = await (await page.request.get(`${modelURL}/requests`)).json();
  return body.requests.filter((request: { credential: string }) => request.credential === credential);
}
async function signIn(page: Page) {
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes\/?$/, { timeout: 15_000 });
}
// Everything the browser receives is kept and checked for credentials.
function record(page: Page) {
  const bodies: Promise<string>[] = [];
  // Only a finished request has a body to read.
  page.on("requestfinished", (request) =>
    bodies.push(request.response().then((response) => response?.text() ?? "").catch(() => "")),
  );
  return async () => (await Promise.all(bodies)).join("\n");
}
async function openAdd(page: Page) {
  await page.goto(`${base}/providers/`);
  await page.getByRole("button", { name: "Add provider" }).click();
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Add provider");
}
// The first step offers the types; choosing one opens its form.
const kindName = {
  "codex-chatgpt": "Codex (ChatGPT sign-in)",
  "codex-api-key": "Codex (API key)",
  "openrouter-api-key": "OpenRouter (API key)",
  "claude-api-key": "Claude (API key)",
} as const;
type Kind = keyof typeof kindName;
// What the stand-in lists for each, in its order and paged two at a time.
const listed: Record<Kind, string[]> = {
  "codex-chatgpt": ["gpt-6.3-astra", "gpt-6-sol", "gpt-6-luna", "fixture-hidden"],
  "codex-api-key": ["gpt-6.3-astra", "gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "fixture-embedding"],
  "openrouter-api-key": ["fixture/alpha", "fixture/beta:free", "fixture/gamma", "~fixture/latest", "fixture/embedding"],
  "claude-api-key": ["claude-fixture-opus", "claude-fixture-sonnet", "claude-fixture-haiku"],
};
async function choose(page: Page, type: Kind) {
  await page.getByRole("button", { name: `Select ${kindName[type]}`, exact: true }).click();
  // No model is picked for the operator, and none can be before the list is.
  await expect(page.getByLabel("Default model")).toBeDisabled();
  await expect(page.getByLabel("Default model")).toHaveValue("");
}
const testConnection = (page: Page) => page.getByRole("button", { name: "Test connection" }).click();
const addButton = (page: Page) => page.getByRole("button", { name: "Add provider" });
const result = (page: Page) => page.locator("main form").getByRole("status");
const actions = (page: Page) => page.locator('[data-i7n-name="providers.detail.actions"]');
const submit = (page: Page) => page.getByRole("button", { name: "Add provider" }).click();
const alert = (page: Page) => page.locator("main").getByRole("alert");
const details = (page: Page) => page.locator('[data-i7n-name="providers.card.credential"]');
const described = (page: Page) => page.locator('[data-i7n-name="description-card.card.root"]');
const rows = (page: Page) => page.locator('[data-i7n-name="providers.list.table"]').getByRole("row");
async function stored(page: Page, name: string) {
  const response = await page.request.get(`${base}/api/providers/${encodeURIComponent(name)}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).provider;
}
const local = (page: Page, value: string) => page.evaluate((x) => new Date(x).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }).replace(/\s/g, " "), value);

test(`an operator adds a provider of every type in the browser ${tag}`, async ({ page }) => {
  test.setTimeout(150_000);
  const received = record(page);
  // Without a session the pages lead to sign-in and the API refuses.
  await page.goto(`${base}/providers/`);
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get(`${base}/api/providers`)).status()).toBe(401);
  expect((await page.request.post(`${base}/api/provider-tests`, { data: {} })).status()).toBe(401);
  await signIn(page);
  await page.getByRole("link", { name: "Providers" }).click();
  await expect(page.locator("h1")).toHaveText("Providers");

  // All four types are offered, each with its service's mark, and nothing can
  // be added before one is chosen.
  await openAdd(page);
  const types = page.locator('[data-i7n-name="providers.create.types"] tbody tr');
  await expect(types).toHaveCount(4);
  for (const [index, [type, logo]] of [["codex-chatgpt", "codex"], ["codex-api-key", "codex"], ["openrouter-api-key", "openrouter"], ["claude-api-key", "claude-code"]].entries()) {
    await expect(types.nth(index)).toContainText(kindName[type as Kind]);
    await expect(types.nth(index).locator('[data-i7n-name="providers.create.logo"]')).toHaveAttribute("data-kind", logo);
  }
  await expect(types.nth(1).locator("img")).toHaveAttribute("src", "/agents/openai.svg");
  await expect(types.nth(2).locator('img[data-on="light"]')).toHaveAttribute("src", "/agents/openrouter.svg");
  await expect(types.nth(3).locator("img")).toHaveAttribute("src", "/agents/claude.svg");
  // The name beside the mark is what a screen reader is given.
  await expect(types.nth(3).getByRole("img")).toHaveCount(0);
  await expect(addButton(page)).toHaveCount(0);
  await captureScreen(page, "provider-add-types");

  // The two steps: the credential and its test, then the model and Add.
  const directory = mkdtempSync(join(tmpdir(), "provider-gui-"));
  const content = harness("signin", "gui-add");
  const signed = JSON.parse(content).tokens;
  writeFileSync(join(directory, "auth.json"), content);
  const keys: Record<string, string> = {
    "codex-api-key": `sk-${secret("key")}`,
    "openrouter-api-key": `sk-or-${secret("router")}`,
    "claude-api-key": `sk-ant-${secret("claude")}`,
  };
  const added: [string, Kind, string][] = [
    ["gui sign-in", "codex-chatgpt", "fixture-hidden"],
    ["gui-key", "codex-api-key", "gpt-6-sol"],
    ["gui-router", "openrouter-api-key", "fixture/beta:free"],
    ["gui-claude", "claude-api-key", "claude-fixture-haiku"],
  ];
  const requests: Record<Kind, number> = { "codex-chatgpt": 1, "codex-api-key": 3, "openrouter-api-key": 4, "claude-api-key": 2 };
  for (const [name, type, picked] of added) {
    await openAdd(page);
    await choose(page, type);
    await page.getByLabel("Name").fill(name);
    await expect(addButton(page)).toBeDisabled();
    if (type === "codex-chatgpt") {
      await page.getByLabel(/Upload the sign-in file/).setInputFiles(join(directory, "auth.json"));
      await page.getByLabel("Description").fill("added in the browser");
    } else {
      await page.getByLabel("API key").fill(keys[type]);
      await expect(page.getByLabel("API key")).toHaveAttribute("type", "password");
    }
    await testConnection(page);
    await expect(result(page)).toContainText("valid");
    await expect(page.getByLabel("Default model").locator("option")).toHaveText(["Choose a model", ...listed[type]]);
    // Testing adds nothing, and Add waits for a model.
    expect((await page.request.get(`${base}/api/providers/${encodeURIComponent(name)}`)).status()).toBe(404);
    await expect(addButton(page)).toBeDisabled();
    await page.getByLabel("Default model").selectOption(picked);
    if (type === "codex-chatgpt") await captureScreen(page, "provider-add-chatgpt");
    if (type === "codex-api-key") await captureScreen(page, "provider-add-api-key");
    if (type === "openrouter-api-key") await captureScreen(page, "provider-add-openrouter", addButton(page));
    await submit(page);
    await expect(page).toHaveURL(new RegExp(`/providers/${encodeURIComponent(name)}/$`));
    await expect(details(page)).toContainText(kindName[type]);
    await expect(actions(page)).toContainText(`Currently ${picked}`);
    await expect(header(page)).toContainText("valid");
    // One fetch of the list, however many pages it takes.
    expect(await model(page, type === "codex-chatgpt" ? signed.access_token : keys[type])).toHaveLength(requests[type]);
  }
  rmSync(directory, { recursive: true, force: true });

  // Labels are edited on the provider's page.
  await page.goto(`${base}/providers/gui%20sign-in/`);
  await page.getByRole("button", { name: "Edit description", exact: true }).click();
  const labelled = page.getByRole("dialog", { name: "Edit description and labels" });
  await labelled.getByLabel("Label 1 key").fill("surface");
  await labelled.getByLabel("Label 1 value").fill("gui");
  await labelled.getByRole("button", { name: "Save", exact: true }).click();
  await expect(labelled).toBeHidden();
  await page.reload();
  const file = await stored(page, "gui sign-in");
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("gui sign-in");
  await expect(page.getByText("added in the browser")).toBeVisible();
  await expect(described(page)).toContainText("Labels: surface=gui");
  await expect(details(page)).toContainText(await local(page, file.credential_changed_at));
  await expect(page.getByText("No agents use this provider.")).toBeVisible();
  await captureScreen(page, "provider-detail", page.getByText("No agents use this provider."));

  // A duplicate name shows its reason and saves nothing.
  await openAdd(page);
  await choose(page, "codex-api-key");
  await page.getByLabel("Name").fill("gui-key");
  await page.getByLabel("API key").fill(keys["codex-api-key"]);
  await testConnection(page);
  await page.getByLabel("Default model").selectOption("gpt-6-luna");
  await submit(page);
  await expect(alert(page)).toContainText('a provider named "gui-key" already exists');

  // A rejected credential and a list that cannot be fetched, for every type,
  // show their reason; there is no model to pick and nothing can be added.
  modelURL ||= harness("model-url").trim();
  const control = async (path: string, credential: string, reason?: string) =>
    expect((await page.request.post(`${modelURL}/${path}`, { data: { credential, reason } })).ok()).toBe(true);
  const unusable: string[] = [];
  for (const type of Object.keys(kindName) as Kind[]) {
    const byFile = type === "codex-chatgpt";
    const contents = byFile ? harness("signin", `gui-unusable`) : `sk-${secret("unusable")}`;
    const credential = byFile ? JSON.parse(contents).tokens.access_token : contents;
    unusable.push(credential);
    for (const [path, reason, shown] of [
      ["refuse", "stand-in: this credential is revoked", "was not accepted"],
      ["unlist", "stand-in: the list is out", "the list of models could not be fetched"],
    ]) {
      await control(path, credential, reason);
      await openAdd(page);
      await choose(page, type);
      await page.getByLabel("Name").fill("gui-unusable");
      if (byFile) await page.getByLabel(/Upload the sign-in file/).setInputFiles({ name: "auth.json", mimeType: "application/json", buffer: Buffer.from(contents) });
      else await page.getByLabel("API key").fill(contents);
      await testConnection(page);
      await expect(result(page)).toContainText(shown);
      await expect(result(page)).toContainText(reason);
      await expect(page.getByLabel("Default model")).toBeDisabled();
      await expect(addButton(page)).toBeDisabled();
      await control("accept", credential);
    }
  }
  await page.goto(`${base}/providers/gui-unusable/`);
  await expect(alert(page)).toContainText("provider not found");

  // Same result: what the browser added reads the same over HTTP and clawctl,
  // and what they add reads the same in the browser.
  const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });
  cli("", "server", "set", base!);
  cli(password + "\n", "sign-in", "--password-stdin");
  for (const [name] of added) {
    const kept = await stored(page, name);
    const printed = cli("", "provider", "describe", name);
    for (const line of [`Name: ${name}`, `Type: ${kept.type}`, `Default model: ${kept.default_model}`, `Credential changed: ${kept.credential_changed_at}`])
      expect(printed).toContain(line);
  }
  const cliKey = `sk-${secret("cli")}`;
  cli(cliKey + "\n", "provider", "create", "cli-for-gui", "--type", "openrouter-api-key", "--model", "fixture/gamma");
  const httpKey = `sk-${secret("http")}`;
  const created = await page.request.post(`${base}/api/providers`, {
    data: { name: "http-for-gui", type: "claude-api-key", credential: httpKey, model: "claude-fixture-sonnet" },
  });
  expect(created.status()).toBe(201);
  // A name with a format character is painted with it shown, never raw.
  const bidi = "gui\u202egpj";
  const printed = "gui\\u202egpj";
  expect((await page.request.post(`${base}/api/providers`, { data: { name: bidi, type: "codex-api-key", credential: httpKey, model: "gpt-6-sol" } })).status()).toBe(201);
  await page.goto(`${base}/providers/`);
  for (const [name, type, picked] of [
    ...added,
    ["cli-for-gui", "openrouter-api-key", "fixture/gamma"],
    ["http-for-gui", "claude-api-key", "claude-fixture-sonnet"],
    [printed, "codex-api-key", "gpt-6-sol"],
  ]) {
    const kept = await stored(page, name === printed ? bidi : name);
    const row = rows(page).filter({ has: page.getByRole("link", { name, exact: true }) });
    for (const value of [kindName[type as Kind], picked, await local(page, kept.credential_changed_at)]) await expect(row).toContainText(value);
  }
  await expect(page.locator("main")).not.toContainText("\u202e");
  await captureScreen(page, "providers-list");
  await page.getByRole("link", { name: printed, exact: true }).click();
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText(printed);
  await page.getByRole("button", { name: "Delete provider" }).click();
  const removing = page.getByRole("dialog", { name: `Delete ${printed}?` });
  await expect(removing).toBeVisible();
  await removing.getByRole("button", { name: "Delete provider" }).click();
  await expect(page.getByText(`Deleted provider ${printed}.`)).toBeVisible();
  await page.getByRole("link", { name: "cli-for-gui", exact: true }).click();
  await expect(actions(page)).toContainText("Currently fixture/gamma");
  await expect(page.getByText("No agents use this provider.")).toBeVisible();

  // No credential is on the page, in anything the browser received, or in the
  // server's log.
  const surfaces = [await page.content(), await received(), compose("logs", "--no-color", "server")].join("\n");
  for (const value of [signed.access_token, signed.refresh_token, ...Object.values(keys), ...unusable, cliKey, httpKey]) expect(surfaces).not.toContain(value);
});

// #1176: an operator replaces a provider's credential and changes its details.
const harness = (...args: string[]) => execFileSync("scripts/test-host.sh", args, { encoding: "utf8" });
const command = (sandbox: string) => `clawctl sandbox sync ${sandbox} --host test-host`;
async function api(page: Page, method: string, path: string, data?: unknown) {
  const response = await page.request.fetch(`${base}${path}`, { method, data });
  expect(response.ok(), `${method} ${path}: ${response.status()} ${await response.text()}`).toBe(true);
  return response.json();
}
const sandboxNames = ["edit-gui-one", "edit-gui-two", "edit-gui-three", "edit-gui-four"];
async function states(page: Page) {
  const host = (await api(page, "GET", "/api/hosts/test-host")).host;
  return sandboxNames.map((id) => host.sandboxes.find((sandbox: { identifier: string }) => sandbox.identifier === id)?.state);
}
async function apply(page: Page, kind: "install" | "sync", sandbox: string) {
  const { operation } = await api(page, "POST", `/api/sandboxes/${sandbox}/${kind}`, { host: "test-host" });
  await expect
    .poll(async () => {
      const logs = await api(page, "GET", `/api/sandboxes/${sandbox}/logs?host=test-host`);
      return logs.operations.find((candidate: { id: string }) => candidate.id === operation.id)?.status;
    }, { timeout: 60_000 })
    .toBe("succeeded");
}
const editDialog = (page: Page, title: string | RegExp) => page.getByRole("dialog", { name: title });
const needsSync = (page: Page) => page.locator('[data-i7n-name="providers.detail.needs-sync"]');
const header = (page: Page) => page.locator('[data-i7n-name="providers.detail.summary"]');
const replaceTitle = /^Replace the credential of /;
const agentsTable = (page: Page) => page.locator('[data-i7n-name="providers.agents.table"]');

test("an operator updates a provider in the browser @provider-1176", async ({ page }) => {
  test.setTimeout(240_000);
  const received = record(page);
  await page.goto(`${base}/providers/edit%20gui%20key/`);
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.patch(`${base}/api/providers/edit%20gui%20key`, { data: { description: "x" } })).status()).toBe(401);
  await signIn(page);
  harness("acquire");
  const directory = mkdtempSync(join(tmpdir(), "provider-edit-"));
  try {
    const key = `sk-${secret("edit-key")}`;
    const next = `sk-${secret("edit-next")}`;
    const refused = `sk-${secret("edit-refused")}`;
    const refresh = secret("edit-refresh");
    const refreshNext = secret("edit-refresh-next");
    await api(page, "POST", "/api/providers", { name: "edit gui key", type: "codex-api-key", credential: key, model: "gpt-6.3-astra" });
    await api(page, "POST", "/api/providers", { name: "edit gui file", type: "codex-chatgpt", credential: harness("signin", refresh), model: "gpt-6.3-astra" });
    for (const id of sandboxNames) await api(page, "POST", "/api/sandboxes", { name: id.replaceAll("-", " ") });
    // The default of one agent, only held by another; the rest do not have it.
    for (const [name, sandbox, providers] of [
      ["edit gui first", "edit-gui-one", ["edit gui key"]],
      ["edit gui second", "edit-gui-two", ["edit gui file", "edit gui key"]],
      ["edit gui third", "edit-gui-three", ["edit gui file"]],
    ] as const)
      await api(page, "POST", "/api/agents", { name, type: "codex", sandbox, providers });
    for (const id of sandboxNames) await apply(page, "install", id);
    const installed = ["installed", "installed", "installed", "installed"];
    const marked = ["configured", "configured", "installed", "installed"];
    expect(await states(page)).toEqual(installed);
    const resync = async () => {
      await apply(page, "sync", "edit-gui-one");
      await apply(page, "sync", "edit-gui-two");
      expect(await states(page)).toEqual(installed);
    };

    await page.goto(`${base}/providers/edit%20gui%20key/`);
    await expect(agentsTable(page).getByRole("row").filter({ hasText: "edit gui second" })).toContainText("configured");
    const added = await stored(page, "edit gui key");
    // The installs asked the model too, so requests are counted from here.
    const used = (await model(page, key)).length;

    // A description and labels change nothing on any host.
    await page.getByRole("button", { name: "Edit description", exact: true }).click();
    const form = editDialog(page, "Edit description and labels");
    // Neither the name nor the type can be changed here.
    await expect(form.getByLabel(/name|type/i)).toHaveCount(0);
    await form.getByLabel("Description").fill("changed in the browser");
    await captureScreen(page, "provider-edit-dialog");
    await form.getByLabel("Label 1 key").fill("surface");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form.getByRole("alert")).toContainText("Every label needs both a key and a value.");
    await form.getByLabel("Label 1 value").fill("gui");
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0);
    await expect(described(page)).toContainText("changed in the browser");
    await expect(described(page)).toContainText("Labels: surface=gui");
    await expect(needsSync(page)).toHaveCount(0);
    expect(await states(page)).toEqual(installed);
    expect((await stored(page, "edit gui key")).credential_changed_at).toBe(added.credential_changed_at);

    // A refused replacement shows why and leaves the previous credential.
    expect(await model(page, key)).toHaveLength(used);
    expect((await page.request.post(`${modelURL}/refuse`, { data: { credential: refused, reason: "fixture: this key is revoked" } })).ok()).toBe(true);
    await page.getByRole("button", { name: "Replace credential" }).click();
    const replace = editDialog(page, replaceTitle);
    await expect(replace.getByLabel("API key")).toHaveAttribute("type", "password");
    await replace.getByLabel("API key").fill(refused);
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace.getByRole("alert")).toContainText("this key is revoked; the previous credential stays in use");
    await captureScreen(page, "provider-replace-credential-dialog");
    expect((await stored(page, "edit gui key")).credential_changed_at).toBe(added.credential_changed_at);
    expect(await states(page)).toEqual(installed);

    // An accepted one shows its new time and the hosts that need a sync.
    await replace.getByLabel("API key").fill(next);
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace).toHaveCount(0);
    const replaced = await stored(page, "edit gui key");
    expect(Date.parse(replaced.credential_changed_at)).toBeGreaterThan(Date.parse(added.credential_changed_at));
    await expect(details(page)).toContainText(await local(page, replaced.credential_changed_at));
    for (const sandbox of ["edit-gui-one", "edit-gui-two"]) await expect(needsSync(page)).toContainText(command(sandbox));
    await expect(needsSync(page)).not.toContainText("edit-gui-three");
    await expect(agentsTable(page).getByRole("row").filter({ hasText: "edit gui first" })).toContainText("configured");
    expect(await states(page)).toEqual(marked);
    expect(await model(page, next)).toHaveLength(1);
    await captureScreen(page, "provider-detail", header(page));

    // The sandbox, host and agent pages show what was affected.
    await page.goto(`${base}/hosts/test-host/sandboxes/`);
    for (const [index, id] of sandboxNames.entries())
      await expect(page.getByRole("row").filter({ hasText: id.replaceAll("-", " ") })).toContainText(new RegExp(marked[index], "i"));
    await page.goto(`${base}/sandboxes/edit-gui-two/hosts/`);
    await expect(page.locator('[data-i7n-name="sandboxes.hosts.table"]')).toContainText(/configured/i);
    await page.goto(`${base}/agents/edit-gui-second/`);
    await expect(page.locator("main").getByRole("status").filter({ hasText: "Changes are not yet on" })).toContainText("1 host");
    await resync();

    // A new default model, by name; it cannot be cleared.
    await page.goto(`${base}/providers/edit%20gui%20key/`);
    await page.getByRole("button", { name: "Edit default model", exact: true }).click();
    const editing = editDialog(page, "Edit default model");
    await expect(editing.getByLabel("Default model")).toHaveValue(added.default_model);
    await editing.getByLabel("Default model").fill("");
    await editing.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing.getByRole("alert")).toContainText("it cannot be left out or cleared");
    await editing.getByLabel("Default model").fill("gpt-6-sol");
    await captureScreen(page, "provider-default-model-dialog");
    await editing.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editing).toHaveCount(0);
    await expect(actions(page)).toContainText("Currently gpt-6-sol");
    await expect(needsSync(page)).toContainText(command("edit-gui-two"));
    expect(await states(page)).toEqual(marked);
    await resync();

    // A sign-in file is replaced by another file.
    await page.goto(`${base}/providers/edit%20gui%20file/`);
    await page.getByRole("button", { name: "Replace credential" }).click();
    writeFileSync(join(directory, "empty.json"), "");
    writeFileSync(join(directory, "auth.json"), harness("signin", refreshNext));
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace.getByRole("alert")).toContainText("Choose the sign-in file.");
    await replace.getByLabel("Sign-in file").setInputFiles(join(directory, "empty.json"));
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace.getByRole("alert")).toContainText("must not be empty; the previous credential stays in use");
    await replace.getByLabel("Sign-in file").setInputFiles(join(directory, "auth.json"));
    await replace.getByRole("button", { name: "Replace credential" }).click();
    await expect(replace).toHaveCount(0);
    for (const sandbox of ["edit-gui-two", "edit-gui-three"]) await expect(needsSync(page)).toContainText(command(sandbox));
    expect(await states(page)).toEqual(["installed", "configured", "configured", "installed"]);
    await apply(page, "sync", "edit-gui-two");
    await apply(page, "sync", "edit-gui-three");

    // Same result: what the browser changed reads the same from clawctl, and a
    // change made there or over HTTP reads the same in the browser.
    const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    const current = await stored(page, "edit gui key");
    const printed = cli("", "provider", "describe", "edit gui key");
    for (const line of [`Description: changed in the browser`, "Labels: surface=gui", "Default model: gpt-6-sol", `Credential changed: ${current.credential_changed_at}`])
      expect(printed).toContain(line);
    cli("", "provider", "edit", "edit gui key", "--description", "changed from clawctl", "--model", "gpt-6-luna");
    await page.goto(`${base}/providers/edit%20gui%20key/`);
    await expect(described(page)).toContainText("changed from clawctl");
    await expect(actions(page)).toContainText("Currently gpt-6-luna");
    await expect(agentsTable(page).getByRole("row").filter({ hasText: "edit gui first" })).toContainText("configured");
    await resync();
    const later = `sk-${secret("edit-later")}`;
    const changed = await api(page, "PATCH", "/api/providers/edit%20gui%20key", { credential: later, labels: { surface: "http" } });
    await page.reload();
    await expect(described(page)).toContainText("surface=http");
    await expect(details(page)).toContainText(await local(page, changed.provider.credential_changed_at));
    await expect(agentsTable(page).getByRole("row").filter({ hasText: "edit gui second" })).toContainText("configured");

    // #1206: the last label, removed from clawctl, is gone over HTTP and here.
    cli("", "provider", "edit", "edit gui key", "--remove-label", "surface");
    expect((await stored(page, "edit gui key")).labels).toEqual({});
    await page.reload();
    await expect(details(page)).toBeVisible();
    await expect(described(page)).not.toContainText("Labels:");
    // Removed in the browser, it is gone from clawctl. A format character shows escaped.
    await api(page, "PATCH", "/api/providers/edit%20gui%20key", { labels: { note: "a\u202eb" } });
    await page.reload();
    await expect(described(page)).toContainText("Labels: note=a\\u202eb");
    await page.getByRole("button", { name: "Edit description", exact: true }).click();
    await form.getByRole("button", { name: "Remove label 1" }).click();
    await form.getByRole("button", { name: "Save" }).click();
    await expect(form).toHaveCount(0);
    await expect(described(page)).not.toContainText("Labels:");
    expect((await stored(page, "edit gui key")).labels).toEqual({});
    expect(cli("", "provider", "describe", "edit gui key")).not.toContain("Labels:");
    // Removed over HTTP, it is gone from clawctl too.
    await api(page, "PATCH", "/api/providers/edit%20gui%20key", { labels: { surface: "http" } });
    expect(cli("", "provider", "describe", "edit gui key")).toContain("Labels: surface=http");
    await api(page, "PATCH", "/api/providers/edit%20gui%20key", { labels: {} });
    expect(cli("", "provider", "describe", "edit gui key")).not.toContain("Labels:");

    const surfaces = [await page.content(), await received(), compose("logs", "--no-color", "server")].join("\n");
    for (const value of [key, next, refused, later, refresh, refreshNext]) expect(surfaces).not.toContain(value);
  } finally {
    rmSync(directory, { recursive: true, force: true });
    harness("release");
  }
  for (const id of sandboxNames) {
    const { agents } = await api(page, "GET", `/api/agents?sandbox=${id}`);
    await api(page, "DELETE", `/api/sandboxes/${id}`, { confirm_name: id.replaceAll("-", " "), hosts: [], agents: agents.map((agent: { name: string }) => agent.name) });
  }
});

// #1177: an operator removes a provider.
test("an operator removes a provider in the browser @provider-1177", async ({ page }) => {
  test.setTimeout(240_000);
  const received = record(page);
  const path = "/api/providers/remove%20gui%20key";
  expect((await page.request.delete(`${base}${path}`, { data: {} })).status()).toBe(401);
  await signIn(page);
  const key = `sk-${secret("remove")}`;
  const sandboxes = ["remove-gui-one", "remove-gui-two", "remove-gui-three"];
  const onHost = async () => {
    const host = (await api(page, "GET", "/api/hosts/test-host")).host;
    return sandboxes.map((id) => host.sandboxes.find((sandbox: { identifier: string }) => sandbox.identifier === id)?.state);
  };
  const dialog = page.getByRole("dialog", { name: "Delete remove gui key?" });
  const removeButton = () => page.getByRole("button", { name: "Delete provider" });
  const table = page.locator('[data-i7n-name="agents.providers.table"]');
  // A failed agent says so in its header and gives the reason on its Overview.
  const failed = page.locator('[data-i7n-name="agents.detail.summary"]').getByText("failed", { exact: true });
  const failure = page.locator('[data-i7n-name="agents.key-value-list.details"]');
  const takeOff = async () => {
    await page.getByRole("button", { name: "Remove remove gui key", exact: true }).click();
    await page.getByRole("dialog", { name: /^Remove remove gui key from / }).getByRole("button", { name: "Remove", exact: true }).click();
  };
  harness("acquire");
  try {
    for (const [name, type, credential] of [
      ["remove gui key", "codex-api-key", key],
      ["remove gui other", "codex-chatgpt", harness("signin", "remove-gui-other")],
      ["remove gui spare", "codex-chatgpt", harness("signin", "remove-gui-spare")],
    ])
      await api(page, "POST", "/api/providers", { name, type, credential, model: "gpt-6.3-astra" });
    for (const id of sandboxes) await api(page, "POST", "/api/sandboxes", { name: id.replaceAll("-", " ") });
    const agent = (name: string, sandbox: string, providers: string[]) =>
      api(page, "POST", "/api/agents", { name, type: "codex", sandbox, providers });
    await agent("remove-gui-first", "remove-gui-one", ["remove gui key"]);
    await agent("remove-gui-second", "remove-gui-two", ["remove gui key", "remove gui other"]);
    await agent("remove-gui-third", "remove-gui-three", ["remove gui other"]);
    for (const id of sandboxes) await apply(page, "install", id);

    // A provider no agent uses asks the same and affects nothing else.
    await page.goto(`${base}/providers/remove%20gui%20spare/`);
    await removeButton().click();
    const spare = page.getByRole("dialog", { name: "Delete remove gui spare?" });
    await expect(spare).toContainText("No agent uses it.");
    await spare.getByRole("button", { name: "Delete provider" }).click();
    await expect(page.getByText("Deleted provider remove gui spare.")).toBeVisible();
    await expect(needsSync(page)).toHaveCount(0);
    expect(await onHost()).toEqual(["installed", "installed", "installed"]);

    // Told the agents, their sandboxes and hosts; cancelling removes nothing.
    await page.goto(`${base}/providers/remove%20gui%20key/`);
    await removeButton().click();
    for (const text of [
      "remove-gui-first (sandbox remove gui one)",
      "remove-gui-second (sandbox remove gui two)",
      "installed on 1 host: test-host",
      "Each host keeps the credential until the sandbox is synced or uninstalled there.",
    ])
      await expect(dialog).toContainText(text);
    await expect(dialog).not.toContainText("remove-gui-third");
    await captureScreen(page, "provider-remove-dialog");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect((await stored(page, "remove gui key")).agents).toHaveLength(2);

    // Another surface changes who uses it while the confirmation is open: the
    // refusal is shown with the new scope, and needs a fresh decision.
    await removeButton().click();
    await api(page, "PATCH", "/api/agents/remove-gui-third", { add_providers: ["remove gui key"] });
    await dialog.getByRole("button", { name: "Delete provider" }).click();
    await expect(dialog.getByRole("alert")).toContainText("what uses the provider changed");
    await expect(dialog).toContainText("remove-gui-third (sandbox remove gui three)");
    await api(page, "PATCH", "/api/agents/remove-gui-third", { remove_providers: ["remove gui key"] });
    await dialog.getByRole("button", { name: "Delete provider" }).click();
    await expect(dialog.getByRole("alert")).toContainText("remove-gui-first, remove-gui-second;");
    await expect(dialog).not.toContainText("remove-gui-third");
    await apply(page, "sync", "remove-gui-three");
    expect((await stored(page, "remove gui key")).agents).toHaveLength(2);

    await dialog.getByRole("button", { name: "Delete provider" }).click();
    await expect(page.getByText("Deleted provider remove gui key.")).toBeVisible();
    for (const id of ["remove-gui-one", "remove-gui-two"]) await expect(needsSync(page)).toContainText(command(id));
    await expect(needsSync(page)).not.toContainText("remove-gui-three");
    expect((await page.request.get(`${base}${path}`)).status()).toBe(404);
    expect(await onHost()).toEqual(["configured", "configured", "installed"]);
    await page.goto(`${base}/providers/`);
    await expect(rows(page).filter({ hasText: "remove gui other" })).toHaveCount(1);
    await expect(rows(page).filter({ hasText: "remove gui key" })).toHaveCount(0);
    await page.goto(`${base}/providers/remove%20gui%20key/`);
    await expect(alert(page)).toContainText("provider not found");

    // Each agent stays, is Failed and lists the provider as removed.
    const reason = "provider remove gui key was removed";
    await page.goto(`${base}/agents/`);
    for (const name of ["remove-gui-first", "remove-gui-second"])
      await expect(page.getByRole("row").filter({ hasText: name })).toContainText("failed");
    await page.goto(`${base}/sandboxes/remove-gui-one/agents/`);
    await expect(page.locator('[data-i7n-name="sandboxes.agents.table"]')).toContainText("failed");
    await page.goto(`${base}/agents/remove-gui-second/`);
    await expect(failure).toContainText(reason);
    await page.goto(`${base}/agents/remove-gui-second/providers/`);
    await expect(failed).toBeVisible();
    const gone = table.getByRole("row").filter({ hasText: "remove gui key" });
    await expect(gone).toContainText("Deleted");
    await expect(gone.locator('[data-i7n-name="agents.provider.default"]')).toBeVisible();
    await expect(gone.getByRole("button", { name: /as default$/ })).toHaveCount(0);
    await captureScreen(page, "agent-providers-warning", table);
    for (const id of ["remove-gui-one", "remove-gui-two"]) await apply(page, "sync", id);

    // Taking it off recovers the agent; the next provider becomes the default.
    await takeOff();
    await expect(failed).toHaveCount(0);
    await expect(table.getByRole("row").filter({ hasText: "remove gui other" }).locator('[data-i7n-name="agents.provider.default"]')).toBeVisible();
    await page.goto(`${base}/agents/remove-gui-second/`);
    await expect(page.locator('[data-i7n-name="agents.key-value-list.details"]')).toContainText("configured");
    await page.goto(`${base}/agents/remove-gui-first/providers/`);
    await takeOff();
    await expect(page.getByText("This agent has no provider")).toBeVisible();
    await expect(failed).toHaveCount(0);

    // Same result: a removal from clawctl reads the same here and over HTTP.
    const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });
    cli("", "server", "set", base!);
    cli(password + "\n", "sign-in", "--password-stdin");
    expect(cli("", "provider", "get")).not.toContain("remove gui key ");
    cli("", "provider", "delete", "remove gui other", "--yes");
    await page.goto(`${base}/agents/remove-gui-third/`);
    await expect(failure).toContainText("provider remove gui other was removed");
    await page.goto(`${base}/agents/remove-gui-third/providers/`);
    await expect(table.getByRole("row").filter({ hasText: "remove gui other" })).toContainText("Deleted");
    expect((await api(page, "GET", "/api/agents/remove-gui-third")).agent.state).toBe("failed");
    expect((await onHost())[2]).toBe("configured");

    const surfaces = [await page.content(), await received(), compose("logs", "--no-color", "server")].join("\n");
    expect(surfaces).not.toContain(key);
  } finally {
    harness("release");
  }
  for (const id of sandboxes) {
    const { agents } = await api(page, "GET", `/api/agents?sandbox=${id}`);
    await api(page, "DELETE", `/api/sandboxes/${id}`, { confirm_name: id.replaceAll("-", " "), hosts: [], agents: agents.map((agent: { name: string }) => agent.name) });
  }
});
