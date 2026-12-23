// #1173 browser acceptance: an operator adds Codex providers. Runs in an owned
// host-operations fixture; the model service is the shared stand-in and every
// credential is made up.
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
  await expect(page).toHaveURL(/\/hosts\/?$/, { timeout: 15_000 });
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
  await expect(page.getByRole("heading", { name: "Add provider" })).toBeVisible();
  await expect(page.getByLabel("Default model")).toHaveText("gpt-6.3-astra");
}
const submit = (page: Page) => page.getByRole("button", { name: "Add provider" }).click();
const alert = (page: Page) => page.locator("main").getByRole("alert");
const details = (page: Page) => page.locator('[data-i7n-name="providers.key-value-list.details"]');
const models = (page: Page) => page.locator('[data-i7n-name="providers.models.table"]');
const rows = (page: Page) => page.locator('[data-i7n-name="providers.list.table"]').getByRole("row");
async function stored(page: Page, name: string) {
  const response = await page.request.get(`${base}/api/providers/${encodeURIComponent(name)}`);
  expect(response.ok()).toBe(true);
  return (await response.json()).provider;
}
const local = (page: Page, value: string) => page.evaluate((x) => new Date(x).toLocaleString(), value);

test(`an operator adds both Codex provider types in the browser ${tag}`, async ({ page }) => {
  test.setTimeout(90_000);
  const received = record(page);
  // Without a session the pages lead to sign-in and the API refuses.
  await page.goto(`${base}/providers/`);
  await expect(page).toHaveURL(/\/sign-in/);
  expect((await page.request.get(`${base}/api/providers`)).status()).toBe(401);
  await signIn(page);
  await page.getByRole("link", { name: "Providers" }).click();
  await expect(page.locator('[data-i7n-name="providers.list.header"]')).toBeVisible();

  const refresh = secret("refresh");
  const directory = mkdtempSync(join(tmpdir(), "provider-gui-"));
  const content = JSON.stringify({ tokens: { refresh_token: refresh } }) + "\n";
  writeFileSync(join(directory, "auth.json"), content);
  await openAdd(page);
  // Only the two Codex types are offered.
  await expect(page.locator('[data-i7n-name="providers.type.control"] button')).toHaveText(["ChatGPT sign-in file", "API key"]);
  await submit(page);
  await expect(page).toHaveURL(/\/providers\/new\/?$/);
  await page.getByLabel("Name").fill("gui sign-in");
  await page.getByLabel("Sign-in file").setInputFiles(join(directory, "auth.json"));
  await expect(page.locator('[data-i7n-name="providers.field.file"]')).toContainText(`File to send: auth.json (${content.length} bytes)`);
  await page.getByLabel("Description").fill("added in the browser");
  await page.getByLabel("Labels (JSON object)").fill('{"surface":"gui"}');
  await captureScreen(page, "provider-add-chatgpt");
  await submit(page);
  await expect(page).toHaveURL(/\/providers\/gui%20sign-in\/$/);
  rmSync(directory, { recursive: true, force: true });
  await page.reload();
  const file = await stored(page, "gui sign-in");
  await expect(page.getByRole("heading", { name: "gui sign-in" })).toBeVisible();
  await expect(page.getByText("added in the browser")).toBeVisible();
  await expect(details(page)).toContainText("codex-chatgpt");
  await expect(details(page)).toContainText("surface=gui");
  await expect(details(page)).toContainText(await local(page, file.credential_changed_at));
  await expect(page.getByText("No agents use this provider.")).toBeVisible();
  await expect(models(page).getByRole("row").filter({ hasText: "Default" })).toContainText("gpt-6.3-astra");
  for (const offered of file.models) {
    const row = models(page).getByRole("row").filter({ hasText: offered.name });
    await expect(row).toContainText(offered.context_window.toLocaleString("en-US"));
    await expect(row).toContainText(offered.max_output_tokens.toLocaleString("en-US"));
    await expect(row).toContainText(offered.thinking_modes.join(", "));
  }
  await captureScreen(page, "provider-detail", page.getByText("No agents use this provider."));

  const key = `sk-${secret("key")}`;
  await openAdd(page);
  await page.getByRole("radio", { name: "API key" }).click();
  await page.getByLabel("Name").fill("gui-key");
  await page.getByLabel("API key").fill(key);
  await expect(page.getByLabel("API key")).toHaveAttribute("type", "password");
  await page.getByLabel("Default model").click();
  const picker = page.getByRole("dialog", { name: "Choose the default model" });
  await picker.getByRole("listitem").filter({ hasText: "gpt-6-sol" }).click();
  await picker.getByRole("button", { name: "Select" }).click();
  await expect(page.getByLabel("Default model")).toHaveText("gpt-6-sol");
  await captureScreen(page, "provider-add-api-key");
  await submit(page);
  await expect(page).toHaveURL(/\/providers\/gui-key\/$/);
  await expect(details(page)).toContainText("codex-api-key");
  await expect(models(page).getByRole("row").filter({ hasText: "Default" })).toContainText("gpt-6-sol");
  expect((await model(page, key)).map((request: { path: string }) => request.path)).toEqual(["/v1/models"]);

  // A duplicate name and a refused key show their reasons and save nothing.
  await openAdd(page);
  await page.getByRole("radio", { name: "API key" }).click();
  await page.getByLabel("Name").fill("gui-key");
  await page.getByLabel("API key").fill(key);
  await submit(page);
  await expect(alert(page)).toContainText('a provider named "gui-key" already exists');
  const refused = `sk-${secret("refused")}`;
  expect((await page.request.post(`${modelURL}/refuse`, { data: { credential: refused, reason: "fixture: this key is revoked" } })).ok()).toBe(true);
  await page.getByLabel("Name").fill("gui-refused");
  await page.getByLabel("API key").fill(refused);
  await submit(page);
  await expect(alert(page)).toContainText("this key is revoked");
  await expect(page).toHaveURL(/\/providers\/new\/?$/);
  await page.goto(`${base}/providers/gui-refused/`);
  await expect(alert(page)).toContainText("provider not found");

  // Same result: what the browser added reads the same over HTTP and clawctl,
  // and what they add reads the same in the browser.
  const cli = (input: string, ...args: string[]) => execFileSync(clawctl!, args, { env, input, encoding: "utf8" });
  cli("", "server", "set", base!);
  cli(password + "\n", "sign-in", "--password-stdin");
  for (const name of ["gui sign-in", "gui-key"]) {
    const added = await stored(page, name);
    const printed = cli("", "provider", "describe", name);
    for (const line of [`Name: ${name}`, `Type: ${added.type}`, `Default model: ${added.default_model}`, `Credential changed: ${added.credential_changed_at}`])
      expect(printed).toContain(line);
    for (const offered of added.models) expect(printed).toContain(`Model: ${offered.name} `);
  }
  const cliKey = `sk-${secret("cli")}`;
  cli(cliKey + "\n", "provider", "create", "cli-for-gui", "--type", "codex-api-key", "--model", "gpt-6-luna");
  const httpKey = `sk-${secret("http")}`;
  const created = await page.request.post(`${base}/api/providers`, { data: { name: "http-for-gui", type: "codex-api-key", credential: httpKey } });
  expect(created.status()).toBe(201);
  await page.goto(`${base}/providers/`);
  for (const [name, type, chosen] of [
    ["gui sign-in", "codex-chatgpt", "gpt-6.3-astra"],
    ["gui-key", "codex-api-key", "gpt-6-sol"],
    ["cli-for-gui", "codex-api-key", "gpt-6-luna"],
    ["http-for-gui", "codex-api-key", "gpt-6.3-astra"],
  ]) {
    const added = await stored(page, name);
    const row = rows(page).filter({ has: page.getByRole("link", { name, exact: true }) });
    for (const value of [type, chosen, await local(page, added.credential_changed_at)]) await expect(row).toContainText(value);
  }
  await captureScreen(page, "providers-list");
  await page.getByRole("link", { name: "cli-for-gui", exact: true }).click();
  await expect(models(page).getByRole("row").filter({ hasText: "Default" })).toContainText("gpt-6-luna");
  await expect(page.getByText("No agents use this provider.")).toBeVisible();

  // No credential is on the page, in anything the browser received, or in the
  // server's log.
  const surfaces = [await page.content(), await received(), compose("logs", "--no-color", "server")].join("\n");
  for (const value of [refresh, key, refused, cliKey, httpKey]) expect(surfaces).not.toContain(value);
});
