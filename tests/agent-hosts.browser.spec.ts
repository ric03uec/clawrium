// #1178 browser acceptance: installing and syncing a sandbox from the pages puts
// its Codex agents on the test host and shows how that ended. Runs in its own
// host-operations fixture with the test host; every credential is made up.
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { openHostDetail, pickerChoices } from "./browser-fixture";
import { captureScreen } from "./screen-captures";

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
