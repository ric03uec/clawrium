import { expect, test } from "@playwright/test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expectOperationAcrossClients, interruptAndRetryAtSelectedStep } from "./host-operation-tracking";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const composeArgs = (project: string) => [
  "compose", "-p", project,
  "-f", "build/docker-compose.yml",
  "-f", "build/docker-compose.test.yml",
  "-f", "build/docker-compose.host-operations.yml",
  ...(process.env.CLAWRIUM_VERIFIER_IMAGE ? ["-f", "build/docker-compose.verifier.yml"] : []),
  ...(process.env.CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE ? ["-f", process.env.CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE] : []),
  "--env-file", "/dev/null",
];

async function openAddHost(page: import("@playwright/test").Page) {
  const dialog = page.getByRole("dialog", { name: "Add host" });
  if (!(await dialog.isVisible().catch(() => false)))
    await page.getByRole("button", { name: "Add host", exact: true }).first().click();
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openHostDetail(page: import("@playwright/test").Page, name: string) {
  const row = page.getByRole("button", { name, exact: true });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" });
    return response.ok ? (await response.json()).host.name : "";
  }, name), { timeout: 15_000 }).toBe(name);
  await row.click();
  await expect(page.getByRole("dialog", { name })).toBeVisible({ timeout: 15_000 });
}

// The list can paint a newly-created host before the detail poll has received
// its complete record. Wait for that named record, then assert the literal
// address in the painted dialog; do not use an arbitrary UI delay.
async function expectConnectivityAddress(page: import("@playwright/test").Page, name: string, address: string) {
  await expect.poll(async () => page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" });
    return response.ok ? (await response.json()).host.address : "";
  }, name), { timeout: 15_000 }).toBe(address);
  const dialog = page.getByRole("dialog", { name, exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Connectivity").getByText(address, { exact: true })).toBeVisible({ timeout: 15_000 });
}

async function setupBlock(page: import("@playwright/test").Page) {
  // Terminal chrome is deliberately not part of the shell input. Read the
  // painted command entry itself, then remove its visual prompt.
  return (await page.getByTestId("host-setup-block").locator(".ds-terminal-entry").innerText())
    .replace(/^\$\s?/, "");
}

function humanBytes(bytes: number) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

test.skip(!base, "requires the isolated GUI integration server");

test("a signed-in browser creates, installs and rotates sandboxes across clients @sandbox-1145 @sandbox-1148", async ({ page }) => {
  const evidenceDirectory = process.env.CLAWRIUM_SANDBOX_EVIDENCE_DIR;
  if (evidenceDirectory) mkdirSync(evidenceDirectory, { recursive: true });
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires isolated authenticated fixture and built clawctl");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/, { timeout: 15_000 });
  // Install on the same normal enrollment identity that operators create,
  // rather than the legacy transport alias supplied by the test container.
  const host = "sandbox-browser-host";
  const setup = await page.request.post(`${base}/api/hosts/setup`, {
    data: { name: host, address: "ssh-target:2222", user: "clawrium", labels: { fixture: "sandbox-browser" } },
  });
  expect(setup.ok()).toBe(true);
  const enrollment = await setup.json() as { enrollment_id: string; setup: string };
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target", "sh", "-s"], { input: enrollment.setup, encoding: "utf8" });
  const hostURL = `${base}/api/hosts/${host}`;
  const request = { data: { enrollment_id: enrollment.enrollment_id } };
  expect((await page.request.post(`${hostURL}/validate`, request)).ok()).toBe(true);
  const initialization = await page.request.post(`${hostURL}/initialize`, request);
  expect(initialization.status()).toBe(202);
  const { operation } = await initialization.json();
  const follow = await page.request.get(`${hostURL}/logs/${operation.id}/follow`);
  expect(follow.ok()).toBe(true);
  expect(await follow.text()).toContain("event: complete");
  const ready = await page.request.get(hostURL);
  expect((await ready.json()).host).toMatchObject({ name: host, readiness: "ready" });
  await page.goto(`${base}/sandboxes`);
  await expect(page.getByRole("button", { name: "Create sandbox", exact: true })).toBeVisible();
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const http = await page.evaluate(async () => {
    const response = await fetch("/api/sandboxes", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "http-browser-sandbox", description: "HTTP origin", labels: { origin: "http" }, max_install_count: 2 }) });
    return response.json();
  });
  const cliOutput = execFileSync(clawctl!, ["sandbox", "create", "cli-browser-sandbox", "--description", "CLI origin", "--label", "origin=cli", "--max-install-count", "4"], { env, encoding: "utf8" });
  await page.getByLabel("Name", { exact: true }).fill("gui-browser-sandbox");
  await page.getByLabel("Description", { exact: true }).fill("GUI origin");
  await page.getByLabel("Labels (JSON object)", { exact: true }).fill('{"origin":"gui"}');
  await page.getByLabel("Max install count", { exact: true }).fill("5");
  await page.getByRole("button", { name: "Create sandbox" }).click();
  await expect(page.getByText("Sandbox created.")).toBeVisible();
  const gui = await page.evaluate(async () => (await (await fetch("/api/sandboxes/gui-browser-sandbox", { credentials: "same-origin" })).json()).sandbox);
  const cli = await page.evaluate(async () => (await (await fetch("/api/sandboxes/cli-browser-sandbox", { credentials: "same-origin" })).json()).sandbox);
  for (const sandbox of [http.sandbox, gui, cli]) {
    const output = execFileSync(clawctl!, ["sandbox", "describe", sandbox.identifier], { env, encoding: "utf8" });
    expect(output).toContain(`Name: ${sandbox.name}`); expect(output).toContain(`Identifier: ${sandbox.identifier}`); expect(output).toContain(`Description: ${sandbox.description}`); expect(output).toContain(`Max install count: ${sandbox.max_install_count}`); expect(output).toContain(`Key fingerprint: ${sandbox.key_fingerprint}`);
    expect(output).toContain(`Labels: origin=${sandbox.labels.origin}`);
    const record = await page.evaluate(async (id) => (await (await fetch(`/api/sandboxes/${id}`, { credentials: "same-origin" })).json()).sandbox, sandbox.identifier);
    expect(record).toMatchObject({ name: sandbox.name, identifier: sandbox.identifier, description: sandbox.description, labels: sandbox.labels, max_install_count: sandbox.max_install_count, key_fingerprint: sandbox.key_fingerprint });
    await page.getByRole("button", { name: sandbox.name, exact: true }).click();
    const detail = page.locator('[data-i7n-name="sandboxes.card.detail"]');
    await expect(detail).toContainText(`Identifier: ${sandbox.identifier}`);
    await expect(detail).toContainText(`Max install count: ${sandbox.max_install_count}`);
    await expect(detail).toContainText(`Labels: origin=${sandbox.labels.origin}`);
    await expect(detail).toContainText(sandbox.description);
    await expect(detail).toContainText(sandbox.key_fingerprint);
  }
  // #1147 starts on the literal signed-in GUI control. The fixture's owned
  // Ubuntu host deliberately keeps the operation running long enough for the
  // browser to paint that state before the same ID completes elsewhere.
  await page.getByRole("button", { name: "http-browser-sandbox", exact: true }).click();
  const sandboxDetail = page.locator('[data-i7n-name="sandboxes.card.detail"]');
  await page.setViewportSize({ width: 390, height: 844 });
  const hostInput = sandboxDetail.getByLabel("Ready host", { exact: true });
  const installButton = sandboxDetail.getByRole("button", { name: "Install on host", exact: true });
  for (const control of [hostInput, installButton]) {
    await control.scrollIntoViewIfNeeded();
    const bounds = await control.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.width).toBeGreaterThan(90);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(390);
  }
  await hostInput.fill(host);
  const installResponse = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/sandboxes/${http.sandbox.identifier}/install`) && response.status() === 202);
  await sandboxDetail.getByRole("button", { name: "Install on host", exact: true }).click();
  const install = await (await installResponse).json() as { operation: { id: string } };
  const installID = install.operation.id;
  const sandboxCreate = page.locator('[data-i7n-name="sandboxes.card.create"]');
  await expect(sandboxCreate.getByRole("alert")).toContainText(`Install operation ${installID} started.`);
  const installRow = page.locator(`[data-operation-id="${installID}"]`);
  await expect(installRow).toContainText("running", { timeout: 15_000 });
  await expect(installRow).toContainText("succeeded", { timeout: 30_000 });
  await expect(installRow).toContainText("sandbox install succeeded");
  await expect(page.getByLabel("Sandbox host states")).toContainText(host);
  await expect(page.getByLabel("Sandbox host states")).toContainText("installed");
  // The page keeps backend rejection text visible after the button is used a
  // second time; no separate API-only assertion stands in for this surface.
  const refusedInstall = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/sandboxes/${http.sandbox.identifier}/install`) && response.status() === 409);
  await sandboxDetail.getByRole("button", { name: "Install on host", exact: true }).click();
  await refusedInstall;
  await expect(sandboxCreate.getByRole("alert")).toContainText(/already installed/i);
  const installLogs = execFileSync(clawctl!, ["sandbox", "logs", http.sandbox.identifier, "--host", host], { env, encoding: "utf8" });
  expect(installLogs).toContain(`${installID} succeeded`);
  expect(installLogs).toContain("sandbox install succeeded");
  const installedRecord = await page.request.get(`${base}/api/sandboxes/${http.sandbox.identifier}/logs`, { params: { host } });
  expect(installedRecord.ok()).toBe(true);
  expect((await installedRecord.json()).operations).toContainEqual(expect.objectContaining({
    id: installID, host, status: "succeeded", lines: expect.arrayContaining(["sandbox install succeeded"]),
  }));

  // Read the HTTP-started operation from the painted detail and the CLI.
  await page.getByRole("button", { name: gui.name, exact: true }).click();
  const accepted = await page.request.post(`${base}/api/sandboxes/${gui.identifier}/install`, { data: { host } });
  expect(accepted.status()).toBe(202);
  const httpOperationID = (await accepted.json()).operation.id;
  const httpOperation = sandboxDetail.locator(`[data-operation-id="${httpOperationID}"]`);
  await expect(httpOperation).toContainText("succeeded", { timeout: 30_000 });
  const httpInstallLogs = execFileSync(clawctl!, ["sandbox", "logs", gui.identifier, "--host", host], { env, encoding: "utf8" });
  expect(httpInstallLogs).toContain(`${httpOperationID} succeeded`);
  expect(httpInstallLogs).toContain("sandbox install succeeded");

  // A CLI-initiated operation against an unrelated account must fail, and
  // both other clients must display the same retained reason and operation.
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target", "useradd", "--create-home", cli.user]);
  const cliInstall = spawnSync(clawctl!, ["sandbox", "install", cli.identifier, "--host", host], { env, encoding: "utf8", timeout: 30_000 });
  expect(cliInstall.error).toBeUndefined();
  expect(cliInstall.status).not.toBeNull();
  expect(cliInstall.status).not.toBe(0);
  expect(cliInstall.stderr).toContain("sandbox user already exists");
  const cliOperationID = /^Operation: (\S+)$/m.exec(cliInstall.stdout)?.[1];
  expect(cliOperationID).toBeTruthy();
  const failedRecord = await page.request.get(`${base}/api/sandboxes/${cli.identifier}/logs`, { params: { host } });
  expect(failedRecord.ok()).toBe(true);
  expect((await failedRecord.json()).operations).toContainEqual(expect.objectContaining({
    id: cliOperationID, host, status: "failed", reason: "sandbox user already exists",
    lines: expect.arrayContaining(["sandbox install failed"]),
  }));
  await page.getByRole("button", { name: cli.name, exact: true }).click();
  const failedOperation = sandboxDetail.locator(`[data-operation-id="${cliOperationID}"]`);
  await expect(failedOperation).toContainText("failed");
  await expect(failedOperation).toContainText("sandbox user already exists");
  await page.goto(`${base}/hosts`);
  await openHostDetail(page, host);
  const hostSandboxes = page.getByLabel("Host sandboxes");
  await expect(hostSandboxes).toContainText("http-browser-sandbox");
  await expect(hostSandboxes.locator(`[data-operation-id="${installID}"]`)).toContainText("succeeded");
  await hostSandboxes.locator(`[data-operation-id="${installID}"]`).getByRole("button").click();
  await expect(hostSandboxes).toContainText("sandbox install succeeded");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1147-host-install-desktop.png") : test.info().outputPath("1147-host-install-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1147-host-install-narrow.png") : test.info().outputPath("1147-host-install-narrow.png"), fullPage: false });
  await page.goto(`${base}/sandboxes`);
  await expect(page.getByRole("button", { name: "http-browser-sandbox", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "http-browser-sandbox", exact: true }).click();
  await expect(page.locator('[data-i7n-name="sandboxes.card.detail"]')).toContainText("HTTP origin");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1147-sandbox-install-desktop.png") : test.info().outputPath("1147-sandbox-install-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await installButton.scrollIntoViewIfNeeded();
  await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1147-sandbox-install-narrow.png") : test.info().outputPath("1147-sandbox-install-narrow.png"), fullPage: false });
  expect(cliOutput).toContain("Name: cli-browser-sandbox");
  expect(gui).toMatchObject({ name: "gui-browser-sandbox", description: "GUI origin", labels: { origin: "gui" }, max_install_count: 5 });
  // #1146 browser editing is a literal painted interaction. It preserves the
  // immutable identity and is visible through the HTTP and CLI clients.
  const createCard = page.locator('[data-i7n-name="sandboxes.card.create"]');
  await createCard.getByLabel("Description", { exact: true }).fill("unfinished create draft");
  await page.getByRole("button", { name: "gui-browser-sandbox", exact: true }).click();
  await expect(createCard.getByLabel("Description", { exact: true })).toHaveValue("unfinished create draft");
  const editDetail = page.locator('[data-i7n-name="sandboxes.card.detail"]');
  await editDetail.getByLabel("Name", { exact: true }).fill("gui-browser-renamed");
  await editDetail.getByLabel("Description", { exact: true }).fill("GUI edited");
  await editDetail.getByLabel("Labels (JSON object)", { exact: true }).fill('{"origin":"gui-edit"}');
  await editDetail.getByLabel("Max install count", { exact: true }).fill("6");
  await editDetail.getByRole("button", { name: "Save sandbox", exact: true }).click();
  await expect(page.getByText("Sandbox updated.")).toBeVisible();
  const renamed = await page.evaluate(async () => (await (await fetch("/api/sandboxes/gui-browser-sandbox", { credentials: "same-origin" })).json()).sandbox);
  expect(renamed).toMatchObject({ name: "gui-browser-renamed", identifier: gui.identifier, user: gui.user, description: "GUI edited", labels: { origin: "gui-edit" }, max_install_count: 6 });
  const beforeRotate = renamed.key_fingerprint;
  await editDetail.getByRole("button", { name: "Replace keys", exact: true }).click();
  await expect(page.getByText("Sandbox keys replaced.")).toBeVisible();
  const rotated = await page.evaluate(async (identifier) => (await (await fetch(`/api/sandboxes/${identifier}`, { credentials: "same-origin" })).json()).sandbox, gui.identifier);
  expect(rotated.identifier).toBe(gui.identifier); expect(rotated.key_fingerprint).not.toBe(beforeRotate); expect(rotated.key_replaced_at).toBeTruthy();
  expect(execFileSync(clawctl!, ["sandbox", "describe", gui.identifier], { env, encoding: "utf8" })).toContain("Name: gui-browser-renamed");
  await page.setViewportSize({ width: 1440, height: 960 }); await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1146-sandbox-edit-desktop.png") : test.info().outputPath("1146-sandbox-edit-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1146-sandbox-edit-narrow.png") : test.info().outputPath("1146-sandbox-edit-narrow.png"), fullPage: false });
  await page.goto(`${base}/settings`);
  const defaultCount = page.getByLabel("Default sandbox max install count", { exact: true });
  await expect(defaultCount).toHaveValue("3");
  await defaultCount.fill("0");
  expect(await defaultCount.evaluate((input: HTMLInputElement) => input.validity.valid)).toBe(false);
  expect(await defaultCount.evaluate((input: HTMLInputElement) => input.validationMessage)).not.toBe("");
  await defaultCount.fill("6");
  await page.getByRole("button", { name: "Save sandbox default", exact: true }).click();
  await expect(page.getByText("Default max install count saved.")).toBeVisible();
  await page.goto(`${base}/sandboxes`);
  await createCard.getByLabel("Name", { exact: true }).fill("gui-default-sandbox");
  await page.getByRole("button", { name: "Create sandbox", exact: true }).click();
  await expect(page.getByText("Sandbox created.")).toBeVisible();
  const inherited = await page.evaluate(async () => (await (await fetch("/api/sandboxes/gui-default-sandbox", { credentials: "same-origin" })).json()).sandbox);
  expect(inherited.max_install_count).toBe(6);
  expect((await page.evaluate(async () => (await (await fetch("/api/sandboxes/http-browser-sandbox", { credentials: "same-origin" })).json()).sandbox)).max_install_count).toBe(2);
  await createCard.getByLabel("Name", { exact: true }).fill("gui-browser-sandbox");
  await page.getByRole("button", { name: "Create sandbox" }).click();
  await expect(page.locator('[data-i7n-name="sandboxes.card.create"]').getByRole("alert")).toContainText("already exists");
  await page.setViewportSize({ width: 1440, height: 960 }); await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1145-sandboxes-desktop.png") : test.info().outputPath("1145-sandboxes-desktop.png"), fullPage: true });
  await page.getByRole("button", { name: "gui-browser-renamed", exact: true }).click();
  await expect(page.getByText("Key fingerprint:")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: evidenceDirectory ? join(evidenceDirectory, "1145-sandboxes-narrow-detail.png") : test.info().outputPath("1145-sandboxes-narrow-detail.png"), fullPage: false });
});

// The preceding lifecycle case leaves this named sandbox installed with its old
// key. Verify that handoff before syncing in a fresh signed-in browser context.
test("a signed-in browser syncs the rotated key and recovers lost access @sandbox-1148", async ({ page }) => {
  const evidenceDirectory = process.env.CLAWRIUM_SANDBOX_EVIDENCE_DIR;
  if (evidenceDirectory) mkdirSync(evidenceDirectory, { recursive: true });
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires the owned sandbox browser fixture");
  const host = "sandbox-browser-host";
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/, { timeout: 15_000 });
  const handoff = await page.request.get(`${base}/api/sandboxes/gui-browser-sandbox`);
  expect(handoff.ok()).toBe(true);
  const { sandbox: rotated } = await handoff.json();
  expect(rotated.hosts).toContainEqual(expect.objectContaining({ name: host, state: "configured" }));
  await page.goto(`${base}/sandboxes`);
  await page.getByRole("button", { name: rotated.name, exact: true }).click();
  const editDetail = page.locator('[data-i7n-name="sandboxes.card.detail"]');
  const path = `/api/sandboxes/${encodeURIComponent(rotated.identifier)}`;
  const state = editDetail.getByLabel("Sandbox host states");
  const row = (id: string) => editDetail.locator(`[data-operation-id="${id}"]`);
  const fixture = (...args: string[]) => execFileSync("docker", [
    ...composeArgs(project!), "exec", "-T", "--user", rotated.user, "ssh-target", ...args,
  ], { encoding: "utf8" });
  const logs = () => execFileSync(clawctl!, ["sandbox", "logs", rotated.identifier, "--host", host], { env, encoding: "utf8" });
  const operation = async (id: string) => {
    const response = await page.request.get(`${base}${path}/logs`, { params: { host } });
    expect(response.ok()).toBe(true);
    const body = await response.json() as { operations: { id: string; status: string; lines: string[]; reason?: string }[] };
    return body.operations.find((item) => item.id === id);
  };
  const keyPath = `/home/${rotated.user}/.ssh/authorized_keys`;
  const beforeRotate = fixture("ssh-keygen", "-lf", keyPath).split(/\s+/)[1];
  expect(beforeRotate).toMatch(/^SHA256:/);
  expect(beforeRotate).not.toBe(rotated.key_fingerprint);
  const userFile = `/home/${rotated.user}/sync-acceptance.txt`;
  fixture("sh", "-ceu", 'printf "%s" "existing sandbox data" > "$1"', "sh", userFile);
  await expect(state).toContainText("configured");
  const started = page.waitForResponse((r) => r.url().endsWith(`${path}/sync`) && r.request().method() === "POST");
  await state.getByRole("button", { name: "Sync", exact: true }).click();
  const accepted = await started;
  expect(accepted.status()).toBe(202);
  const guiID = (await accepted.json()).operation.id;
  await expect(row(guiID)).toContainText("succeeded");
  await expect(state).toContainText("installed");
  const guiRecord = await operation(guiID);
  expect(guiRecord).toMatchObject({ id: guiID, status: "succeeded" });
  const guiLogs = logs();
  expect(guiLogs).toContain(`${guiID} succeeded`);
  expect(guiRecord?.lines.length).toBeGreaterThan(1);
  for (const line of guiRecord!.lines) expect(guiLogs).toContain(line);
  const installedKeys = fixture("ssh-keygen", "-lf", keyPath);
  expect(installedKeys).toContain(rotated.key_fingerprint);
  expect(installedKeys).not.toContain(beforeRotate);

  const beforeSync = fixture("stat", "-c", "%i %y", keyPath);
  const reapplied = await page.request.post(`${base}${path}/sync`, { data: { host } });
  expect(reapplied.status()).toBe(202);
  const httpID = (await reapplied.json()).operation.id;
  await expect(row(httpID)).toContainText("succeeded");
  expect(logs()).toContain(`${httpID} succeeded`);
  expect(fixture("stat", "-c", "%i %y", keyPath)).toBe(beforeSync);

  // The disposable sandbox loses its public authorization. Sync must report
  // the failure, then normal Install must restore access and preserve its data.
  fixture("mv", keyPath, `${keyPath}.fixture-backup`);
  const replacement = await page.request.put(`${base}${path}`, { data: { replace_keys: true } });
  expect(replacement.ok()).toBe(true);
  const recoveryFingerprint = (await replacement.json()).sandbox.key_fingerprint;
  expect(recoveryFingerprint).not.toBe(rotated.key_fingerprint);
  await expect(state).toContainText("configured");
  const rejected = spawnSync(clawctl!, ["sandbox", "sync", rotated.identifier, "--host", host], { env, encoding: "utf8", timeout: 30_000 });
  expect(rejected.error).toBeUndefined();
  expect(rejected.status).not.toBeNull();
  expect(rejected.status).not.toBe(0);
  const cliID = /^Operation: (\S+)$/m.exec(rejected.stdout)?.[1];
  expect(cliID).toBeTruthy();
  const failed = await operation(cliID!);
  expect(failed?.status).toBe("failed");
  expect(failed?.reason).toMatch(/key/i);
  expect(failed?.reason).toMatch(/install/i);
  expect(rejected.stderr).toContain(failed!.reason!);
  await expect(row(cliID!)).toContainText(failed!.reason!);
  await row(cliID!).getByRole("button").click();
  await expect(row(cliID!)).toContainText("sandbox sync failed");
  await expect(state).toContainText("failed");
  const other = await page.request.get(`${base}/api/sandboxes/http-browser-sandbox`);
  expect(other.ok()).toBe(true);
  expect((await other.json()).sandbox.hosts).toContainEqual(expect.objectContaining({ name: host, state: "installed" }));
  if (evidenceDirectory) {
    await row(cliID!).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(evidenceDirectory, "1148-sync-failure-narrow.png") });
  }
  await editDetail.getByLabel("Ready host", { exact: true }).fill(host);
  const recovering = page.waitForResponse((r) => r.url().endsWith(`${path}/install`) && r.request().method() === "POST");
  await editDetail.getByRole("button", { name: "Install on host", exact: true }).click();
  const recovered = await recovering;
  expect(recovered.status()).toBe(202);
  const recoveryID = (await recovered.json()).operation.id;
  await expect(row(recoveryID)).toContainText("succeeded", { timeout: 30_000 });
  await expect(state).toContainText("installed");
  expect(fixture("cat", userFile)).toBe("existing sandbox data");
  expect(fixture("ssh-keygen", "-lf", keyPath)).toContain(recoveryFingerprint);
  if (evidenceDirectory) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await row(recoveryID).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(evidenceDirectory, "1148-sync-recovery-desktop.png") });
  }
});

test("a signed-in browser @catalogue-1144 renders the action list and searchable picker", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires the isolated authenticated browser fixture");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  await page.goto(`${base}/catalogue`, { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-i7n-component="action-list"][data-tone="danger"]')).toBeVisible();
  await expect(page.getByText("Remove preview data", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-authenticated-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const closedNarrowMetrics = await page.evaluate(() => {
    const bounds = (selector: string) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect ? { left: rect.left, right: rect.right, width: rect.width } : null;
    };
    return {
      innerWidth: window.innerWidth,
      actionList: bounds('[data-i7n-component="action-list"]'),
      actionButton: bounds('[data-i7n-name="catalogue.action-list.remove"]'),
      pickerTrigger: bounds('[data-i7n-name="catalogue.button.picker-trigger"]'),
    };
  });
  expect(closedNarrowMetrics.innerWidth).toBe(390);
  for (const bounds of [closedNarrowMetrics.actionList, closedNarrowMetrics.actionButton, closedNarrowMetrics.pickerTrigger]) {
    expect(bounds).not.toBeNull();
    expect(bounds!.left).toBeGreaterThanOrEqual(0);
    expect(bounds!.right).toBeLessThanOrEqual(390);
  }
  await page.locator('[data-i7n-component="action-list"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-authenticated-narrow.png") });
  await page.getByRole("button", { name: "Choose preview agent" }).click();
  const picker = page.getByRole("dialog", { name: "Choose preview agent" });
  await expect(picker).toBeVisible();
  await picker.getByRole("searchbox", { name: "Search items" }).fill("Nova");
  await expect(picker.getByText("Nova", { exact: true })).toBeVisible();
  const openNarrowMetrics = await page.evaluate(() => {
    const rect = document.querySelector('[data-i7n-component="picker-dialog"]')?.getBoundingClientRect();
    return { innerWidth: window.innerWidth, picker: rect && { left: rect.left, right: rect.right, width: rect.width } };
  });
  expect(openNarrowMetrics.innerWidth).toBe(390);
  expect(openNarrowMetrics.picker).not.toBeNull();
  expect(openNarrowMetrics.picker!.left).toBeGreaterThanOrEqual(0);
  expect(openNarrowMetrics.picker!.right).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-authenticated-narrow-picker.png") });
  await picker.getByText("Nova", { exact: true }).click();
  await picker.getByRole("button", { name: "Select" }).click();
  await expect(page.getByText("Selected: Nova", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("a signed-in browser @host-status explicitly checks a host and shares its observation with HTTP and clawctl", async ({ page }) => {
  test.setTimeout(60_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires the isolated host-status fixture and built clawctl");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  const name = "browser-1122-status";
  const compose = composeArgs(project!);
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const setup = await page.evaluate(async (host) => await (await fetch("/api/hosts/setup", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: host, address: "ssh-target:2222", user: "clawrium", labels: { origin: "browser-status" } }) })).json(), name);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "sh", "-s"], { input: setup.setup, encoding: "utf8" });
  const enrollment = await page.evaluate(async ({ host, id }) => {
    const validate = await fetch(`/api/hosts/${encodeURIComponent(host)}/validate`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enrollment_id: id }) });
    const initialize = await fetch(`/api/hosts/${encodeURIComponent(host)}/initialize`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enrollment_id: id }) });
    return [validate.status, initialize.status];
  }, { host: name, id: setup.enrollment_id });
  expect(enrollment).toEqual([200, 202]);
  await expect.poll(async () => page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host.actual_state, name), { timeout: 20_000 }).toBe("ready");
  const checkedHTTP = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}/check`, { method: "POST", credentials: "same-origin" })).json()).host, name);
  await page.reload();
  await openHostDetail(page, name);
  const http = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host, name);
  const machine = page.getByLabel("Machine");
  const connectivity = page.getByLabel("Connectivity");
  await expect(connectivity.locator("time[datetime]").last()).toHaveAttribute("datetime", http.last_observed_at);
  await expect(machine.getByText(`${checkedHTTP.observation.cpu.logical_cores} logical cores`, { exact: true })).toBeVisible();
  await expect(machine.getByText(humanBytes(checkedHTTP.observation.memory.total_bytes), { exact: true })).toBeVisible();
  await expect(machine.getByText(`${humanBytes(checkedHTTP.observation.disk.free_bytes)} free of ${humanBytes(checkedHTTP.observation.disk.total_bytes)} (${checkedHTTP.observation.disk.path})`, { exact: true })).toBeVisible();
  const cli = JSON.parse(execFileSync(clawctl!, ["host", "describe", name, "--json"], { env, encoding: "utf8" })).host;
  const list = JSON.parse(execFileSync(clawctl!, ["host", "list", "--json"], { env, encoding: "utf8" })).hosts.find((host: { name: string }) => host.name === name);
  expect(checkedHTTP).toMatchObject({ readiness: "ready", observation: { reachable: true, managed_state: "present" } });
  expect(cli.last_observed_at).toBe(checkedHTTP.last_observed_at);
  expect(list.last_observed_at).toBe(checkedHTTP.last_observed_at);
  expect(http.observation).toMatchObject({ platform: checkedHTTP.observation.platform, cpu: checkedHTTP.observation.cpu, memory: checkedHTTP.observation.memory, disk: { path: checkedHTTP.observation.disk.path, total_bytes: checkedHTTP.observation.disk.total_bytes } });
  const beforeRead = http.last_observed_at;
  await page.evaluate(async (host) => { await fetch("/api/hosts"); await fetch(`/api/hosts/${encodeURIComponent(host)}`); }, name);
  await page.waitForTimeout(1_100); // Covers a real GUI polling tick, which must remain a passive read.
  const afterRead = JSON.parse(execFileSync(clawctl!, ["host", "describe", name, "--json"], { env, encoding: "utf8" })).host;
  expect(afterRead.last_observed_at).toBe(beforeRead);
  await page.waitForTimeout(1_100);
  execFileSync(clawctl!, ["host", "check", name], { env, encoding: "utf8" });
  const checkedCLI = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host, name);
  expect(checkedCLI.last_observed_at).not.toBe(checkedHTTP.last_observed_at);
  expect(checkedCLI.observation).toMatchObject({ reachable: true, platform: checkedHTTP.observation.platform, cpu: checkedHTTP.observation.cpu, memory: checkedHTTP.observation.memory });
  await page.waitForTimeout(1_100);
  await page.getByRole("button", { name: "Check host" }).click();
  await expect(page.getByRole("status")).toHaveText("Host check completed.");
  const checkedGUI = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host, name);
  expect(checkedGUI.last_observed_at).not.toBe(checkedCLI.last_observed_at);
  expect(JSON.parse(execFileSync(clawctl!, ["host", "describe", name, "--json"], { env, encoding: "utf8" })).host.last_observed_at).toBe(checkedGUI.last_observed_at);
  try {
    execFileSync("./scripts/host-enrollment-fixture.sh", ["remove-managed-state", "ssh-target", "clawrium"], { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
    const missing = spawnSync(clawctl!, ["host", "check", name], { env, encoding: "utf8" });
    expect(missing.status).not.toBe(0);
    const missingState = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host, name);
    expect(missingState.observation.managed_state).not.toBe("present");
    const missingReason = missingState.observation.reason || `managed state is ${missingState.observation.managed_state}`;
    expect(missing.output.join("")).toContain(missingReason);
    const guiMissingCheck = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/hosts/${name}/check`));
    await page.getByRole("button", { name: "Check host" }).click();
    const missingResponse = await guiMissingCheck;
    expect(missingResponse.status()).toBe(200);
    expect((await missingResponse.json()).host.observation.managed_state).not.toBe("present");
    await expect(page.getByRole("status")).toContainText(missingReason);
    execFileSync(clawctl!, ["host", "initialize", name], { env, encoding: "utf8" });
    await expect.poll(async () => page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host.actual_state, name), { timeout: 20_000 }).toBe("ready");
    execFileSync("docker", [...compose, "stop", "ssh-target"], { stdio: "ignore" });
    await page.getByRole("button", { name: "Check host" }).click();
    await expect(page.getByRole("status")).toContainText("host unreachable");
    await expect(page.getByText("Last known state")).toBeVisible();
    const failed = spawnSync(clawctl!, ["host", "check", name], { env, encoding: "utf8" });
    expect(failed.status).not.toBe(0);
    expect(failed.output.join("")).toContain("host unreachable");
    const unreachable = await page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host, name);
    expect(unreachable.observation_age_seconds).toEqual(expect.any(Number));
    expect(unreachable.last_known_observation).toMatchObject({ reachable: true });
    expect(failed.output.join("")).toMatch(/Last observed: .*\(\d+s ago\)/);
  } finally {
    execFileSync("docker", [...compose, "up", "-d", "--wait", "ssh-target"], { stdio: "ignore" });
  }
});

async function openRemovalFixture(page: import("@playwright/test").Page) {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires the isolated host-operation fixture and built clawctl");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  const compose = composeArgs(project!);
  const enrollInGUI = async (host: string, service: string) => {
    await openAddHost(page);
    await page.getByLabel("Host name", { exact: true }).fill(host);
    await page.getByLabel("Address", { exact: true }).fill(`${service}:2222`);
    await page.getByLabel("SSH user").fill("clawrium");
    await page.getByLabel("Labels (JSON object)", { exact: true }).fill('{"origin":"browser-delete"}');
    const setupResponse = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/setup"));
    await page.getByRole("button", { name: "Request setup block" }).click();
    const setupBody = await (await setupResponse).json() as { enrollment_id: string };
    const setup = await setupBlock(page);
    execFileSync("docker", [...compose, "exec", "-T", service, "sh", "-s"], { input: setup!, encoding: "utf8" });
    await page.getByRole("button", { name: "Validate host", exact: true }).click();
    await page.getByRole("button", { name: "Initialize host", exact: true }).click();
    await expect.poll(async () => page.evaluate(async (name) => {
      const response = await fetch(`/api/hosts/${encodeURIComponent(name)}`, { credentials: "same-origin" });
      return response.ok ? (await response.json()).host.actual_state : "missing";
    }, host), { timeout: 30_000 }).toBe("ready");
    await expect(page.getByRole("dialog", { name: host, exact: true })).toBeVisible();
    return setupBody;
  };
  const snapshotManagedKey = (enrollmentID: string, name: string) => execFileSync("docker", [...compose, "exec", "-T", "server", "sh", "-ceu", "key=$(find /var/lib/clawrium/hosts -type f -name \"$1\" ! -name '*.pub' | head -n1); test -n \"$key\"; cp \"$key\" \"/tmp/$2\"; chmod 600 \"/tmp/$2\"", "sh", enrollmentID, name]);
  const managedKeySSH = (name: string, service: string) => spawnSync("docker", [...compose, "exec", "-T", "server", "sh", "-ceu", "ssh -i \"/tmp/$1\" -o IdentitiesOnly=yes -o IdentityAgent=none -o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o ControlMaster=no -o ControlPath=none -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/run/clawrium-test/known_hosts -p 2222 clawrium@\"$2\" true", "sh", name, service], { encoding: "utf8" });
  const expectRemovedEverywhere = async (host: string) => {
    expect((await page.evaluate(async (name) => {
      const response = await fetch(`/api/hosts/${encodeURIComponent(name)}`, { credentials: "same-origin" });
      return response.status;
    }, host))).toBe(404);
    expect((await page.evaluate(async (name) => {
      const response = await fetch(`/api/hosts/${encodeURIComponent(name)}/logs`, { credentials: "same-origin" });
      return response.status;
    }, host))).toBe(404);
    expect(spawnSync(clawctl!, ["host", "describe", host, "--json"], { env, encoding: "utf8" }).status).not.toBe(0);
    expect(spawnSync(clawctl!, ["host", "logs", host], { env, encoding: "utf8" }).status).not.toBe(0);
    await expect(page.getByText(host, { exact: true })).toHaveCount(0);
    await expect(page.locator("[data-operation-id]")).toHaveCount(0);
  };

  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });

  const cli = (...args: string[]) => execFileSync(clawctl!, args, { env, encoding: "utf8" });
  const sandboxDetail = page.locator('[data-i7n-name="sandboxes.card.detail"]');
  const sandboxRecord = async (id: string) => {
    const response = await page.request.get(`${base}/api/sandboxes/${id}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).sandbox;
  };
  const accountExists = (service: string, account: string) => {
    const probe = spawnSync("docker", [...compose, "exec", "-T", service, "getent", "passwd", account], { encoding: "utf8" });
    expect(probe.error).toBeUndefined();
    expect([0, 2]).toContain(probe.status);
    return probe.status === 0;
  };
  const capture = async (filename: string) => {
    const directory = process.env.CLAWRIUM_SANDBOX_EVIDENCE_DIR;
    if (directory) mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: directory ? join(directory, filename) : test.info().outputPath(filename) });
  };
  return { clawctl, env, compose, enrollInGUI, snapshotManagedKey, managedKeySSH, expectRemovedEverywhere, cli, sandboxDetail, sandboxRecord, accountExists, capture };
}

test("uninstall and confirm deletion on a reachable host @host-delete @sandbox-1149", async ({ page }) => {
  test.setTimeout(90_000);
  const { clawctl, env, enrollInGUI, snapshotManagedKey, managedKeySSH, expectRemovedEverywhere, cli, sandboxDetail, sandboxRecord, accountExists, capture } = await openRemovalFixture(page);
  const normal = "browser-1124-normal";
  const normalSetup = await enrollInGUI(normal, "ssh-target");
  const removable = "browser-remove-one";
  const peer = "browser-remove-peer";
  for (const sandbox of [removable, peer]) {
    cli("sandbox", "create", sandbox, "--max-install-count", "1");
    expect(cli("sandbox", "install", sandbox, "--host", normal)).toContain("sandbox install succeeded");
  }
  const removableUser = (await sandboxRecord(removable)).user;
  const peerUser = (await sandboxRecord(peer)).user;
  await page.goto(`${base}/sandboxes`);
  await page.getByRole("button", { name: removable, exact: true }).click();
  await sandboxDetail.getByRole("button", { name: "Uninstall", exact: true }).click();
  const uninstallDialog = page.getByRole("dialog", { name: `Uninstall ${removable} from ${normal}?` });
  await expect(uninstallDialog).toContainText(removableUser);
  await uninstallDialog.getByRole("button", { name: "Cancel" }).click();
  expect(accountExists("ssh-target", removableUser)).toBe(true);
  await sandboxDetail.getByRole("button", { name: "Uninstall", exact: true }).click();
  const uninstall = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/sandboxes/${removable}/uninstall`));
  await uninstallDialog.getByRole("button", { name: "Uninstall", exact: true }).click();
  const accepted = await uninstall;
  expect(accepted.status()).toBe(202);
  const uninstallID = (await accepted.json()).operation.id;
  await expect(sandboxDetail.locator(`[data-operation-id="${uninstallID}"]`)).toContainText("succeeded", { timeout: 30_000 });
  expect((await sandboxRecord(removable)).hosts).toEqual([]);
  expect(cli("sandbox", "logs", removable, "--host", normal)).toContain(`${uninstallID} succeeded`);
  expect(accountExists("ssh-target", removableUser)).toBe(false);
  expect(accountExists("ssh-target", peerUser)).toBe(true);
  expect((await sandboxRecord(peer)).hosts).toContainEqual(expect.objectContaining({ name: normal, state: "installed" }));

  await expect(sandboxDetail.getByLabel("Sandbox host states")).toContainText("No hosts");
  await sandboxDetail.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  const deleteSandbox = page.getByRole("dialog", { name: `Delete ${removable}?` });
  await expect(deleteSandbox).toContainText("no hosts");
  // A separate client adds the association after this dialog was opened.
  // The first click confirms only the original empty inventory.
  expect(cli("sandbox", "install", removable, "--host", normal)).toContain("sandbox install succeeded");
  const stale = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${removable}`));
  await deleteSandbox.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  expect((await stale).status()).toBe(409);
  await expect(deleteSandbox.getByRole("alert")).toBeVisible();
  await expect(deleteSandbox).toContainText(normal);
  expect(accountExists("ssh-target", removableUser)).toBe(true);
  await capture("1149-sandbox-delete-confirmation.png");
  const deletedSandbox = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${removable}`));
  await deleteSandbox.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  expect((await deletedSandbox).status()).toBe(200);
  await expect(page.getByRole("button", { name: removable, exact: true })).toHaveCount(0);
  expect((await page.request.get(`${base}/api/sandboxes/${removable}`)).status()).toBe(404);
  expect(spawnSync(clawctl!, ["sandbox", "describe", removable], { env }).status).not.toBe(0);
  expect(accountExists("ssh-target", removableUser)).toBe(false);
  await page.goto(`${base}/hosts`);
  await openHostDetail(page, normal);
  await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
  await page.getByRole("button", { name: "Delete host", exact: true }).click();
  const normalDeleteDialog = page.getByRole("dialog", { name: `Delete ${normal}` });
  await expect(normalDeleteDialog).toBeVisible();
  await expect(normalDeleteDialog.getByLabel("Affected sandboxes")).toContainText(peer);
  await page.screenshot({ path: test.info().outputPath("1125-hosts-delete.png"), fullPage: true });
  // A GUI cancellation is local only: mismatched confirmation cannot enable a
  // DELETE and the durable host remains visible to both clients.
  await page.getByLabel(`Type ${normal} to confirm deletion`).fill("wrong-name");
  await expect(page.getByRole("button", { name: "Delete host", exact: true })).toBeDisabled();
  expect(JSON.parse(execFileSync(clawctl!, ["host", "describe", normal, "--json"], { env, encoding: "utf8" })).host.name).toBe(normal);
  snapshotManagedKey(normalSetup.enrollment_id, "browser-1124-retired-key");
  expect(managedKeySSH("browser-1124-retired-key", "ssh-target").status).toBe(0);
  await page.keyboard.press("Escape");
  await expect(normalDeleteDialog).toBeHidden();
  await page.getByRole("button", { name: "Delete host", exact: true }).click();
  await normalDeleteDialog.getByLabel(`Type ${normal} to confirm deletion`).fill(normal);
  const normalDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/hosts/${normal}`));
  await normalDeleteDialog.getByRole("button", { name: "Delete host", exact: true }).click();
  const normalResponse = await normalDelete;
  expect(normalResponse.status()).toBe(200);
  expect(await normalResponse.json()).toMatchObject({ deleted: true, name: normal });
  await expect(page.getByRole("status")).toHaveText(`${normal} was deleted.`);
  await expectRemovedEverywhere(normal);
  expect((await sandboxRecord(peer)).hosts).toEqual([]);
  expect(cli("sandbox", "describe", peer)).toContain("Hosts: none");
  expect(accountExists("ssh-target", peerUser)).toBe(false);
  const revoked = managedKeySSH("browser-1124-retired-key", "ssh-target");
  expect(revoked.status).not.toBe(0);
  expect(revoked.output.join("")).toContain("Permission denied");
  // The same name is accepted again from the literal browser setup flow.
  await enrollInGUI(normal, "ssh-target");
  const httpDeleted = await page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { method: "DELETE", credentials: "same-origin" });
    return { status: response.status, body: await response.json() };
  }, normal);
  expect(httpDeleted).toMatchObject({ status: 200, body: { deleted: true, name: normal } });
  await expect(page.getByRole("dialog", { name: normal, exact: true })).toBeHidden();
  await expectRemovedEverywhere(normal);

  const cliDeleted = "browser-1124-cli";
  await enrollInGUI(cliDeleted, "ssh-target");
  expect(execFileSync(clawctl!, ["host", "delete", cliDeleted, "--confirm-name", cliDeleted], { env, encoding: "utf8" })).toContain(`Deleted host: ${cliDeleted}`);
  await expect(page.getByRole("dialog", { name: cliDeleted, exact: true })).toBeHidden();
  await expectRemovedEverywhere(cliDeleted);

});

// Reuse the sandbox retained by the normal host retirement and verify that
// durable handoff before testing forced retirement from a new browser context.
test("recover from unreachable sandbox removal and force a confirmed host deletion @host-delete @sandbox-1149", async ({ page }) => {
  test.setTimeout(90_000);
  const { compose, enrollInGUI, snapshotManagedKey, managedKeySSH, expectRemovedEverywhere, cli, sandboxDetail, sandboxRecord, accountExists, capture } = await openRemovalFixture(page);
  const peer = "browser-remove-peer";
  const retained = await sandboxRecord(peer);
  expect(retained.hosts).toEqual([]);
  const peerUser = retained.user;
  const forced = "browser-1124-forced";
  const forcedSetup = await enrollInGUI(forced, "ssh-target-2");
  expect(cli("sandbox", "install", peer, "--host", forced)).toContain("sandbox install succeeded");
  await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
  snapshotManagedKey(forcedSetup.enrollment_id, "browser-1124-forced-key");
  execFileSync("docker", [...compose, "stop", "ssh-target-2"], { stdio: "ignore" });
  try {
    await page.goto(`${base}/sandboxes`);
    await page.getByRole("button", { name: peer, exact: true }).click();
    await sandboxDetail.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const blockedDelete = page.getByRole("dialog", { name: `Delete ${peer}?` });
    await expect(blockedDelete).toContainText(forced);
    await blockedDelete.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    await expect(blockedDelete.getByRole("alert")).toContainText(forced, { timeout: 25_000 });
    expect((await sandboxRecord(peer)).hosts).toContainEqual(expect.objectContaining({ name: forced, state: "failed" }));
    await expect(sandboxDetail.getByLabel("Sandbox host states")).toContainText("failed");
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("1149-sandbox-delete-failed-narrow.png");
    await blockedDelete.getByRole("button", { name: "Cancel" }).click();
    await page.goto(`${base}/hosts`);
    await openHostDetail(page, forced);
    await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
    await page.getByRole("button", { name: "Delete host", exact: true }).click();
    const forcedDeleteDialog = page.getByRole("dialog", { name: `Delete ${forced}` });
    await expect(forcedDeleteDialog.getByLabel("Affected sandboxes")).toContainText(peer);
    await page.getByLabel(`Type ${forced} to confirm deletion`).fill(forced);
    const failedDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/hosts/${forced}`));
    await forcedDeleteDialog.getByRole("button", { name: "Delete host", exact: true }).click();
    expect((await failedDelete).status()).not.toBe(200);
    await expect(page.getByRole("alert", { name: "Deletion failed" })).toContainText("unreachable");
    const forceDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes(`/api/hosts/${forced}?force=true`));
    await page.getByRole("button", { name: "Force delete host", exact: true }).click();
    const forcedResponse = await forceDelete;
    expect(forcedResponse.status()).toBe(200);
    const forcedBody = await forcedResponse.json();
    expect(forcedBody).toMatchObject({ deleted: true, name: forced, cleanupCommand: expect.any(String) });
    expect((await sandboxRecord(peer)).hosts).toEqual([]);
    expect(forcedBody.cleanupCommand).toContain(peerUser);
    await expect(page.getByTestId("host-cleanup-command").locator(".ds-terminal-entry")).toContainText(forcedBody.cleanupCommand);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await page.getByRole("button", { name: "Copy cleanup command" }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied === forcedBody.cleanupCommand).toBe(true);
    await expectRemovedEverywhere(forced);
    execFileSync("docker", [...compose, "up", "-d", "--wait", "ssh-target-2"], { stdio: "ignore" });
    expect(managedKeySSH("browser-1124-forced-key", "ssh-target-2").status).toBe(0);
    expect(accountExists("ssh-target-2", peerUser)).toBe(true);
    execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "sh", "-s"], { input: copied, encoding: "utf8" });
    execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "test", "!", "-e", "/home/clawrium/.config/clawrium/host-state.json"]);
    expect(accountExists("ssh-target-2", peerUser)).toBe(false);
    const forcedRevoked = managedKeySSH("browser-1124-forced-key", "ssh-target-2");
    expect(forcedRevoked.status).not.toBe(0);
    expect(forcedRevoked.output.join("")).toContain("Permission denied");
    await page.goto(`${base}/sandboxes`);
    await page.getByRole("button", { name: peer, exact: true }).click();
    await sandboxDetail.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const emptyDelete = page.getByRole("dialog", { name: `Delete ${peer}?` });
    await expect(emptyDelete).toContainText("no hosts");
    const emptyRemoval = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${peer}`));
    await emptyDelete.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const removed = await emptyRemoval;
    expect(removed.status()).toBe(200);
    expect(await removed.json()).toMatchObject({ deleted: true, name: peer });
    await expect(emptyDelete).toBeHidden();
    await expect(page.getByRole("button", { name: peer, exact: true })).toHaveCount(0);
    expect((await page.request.get(`${base}/api/sandboxes/${peer}`)).status()).toBe(404);
  } finally {
    execFileSync("docker", [...compose, "up", "-d", "--wait", "ssh-target-2"], { stdio: "ignore" });
  }
});

test("the real browser receives the exported sign-in surface", async ({ page }) => {
  await page.goto(`${base}/sign-in`);
  await expect(page.getByText("Admin sign in")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();

});

test("the real browser renders the approved shell across routes and persists its collapse choice", async ({ page }) => {
  const shellPassword = process.env.CLAWRIUM_LIVE_SHELL_PASSWORD;
  if (shellPassword) {
    await page.goto(`${base}/sign-in`);
    await page.getByLabel("Password").fill(shellPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/hosts$/);
    await expect(page.getByRole("button", { name: "Add host", exact: true })).toBeVisible();
    await expect(page.getByText("No hosts enrolled yet.", { exact: true })).toBeVisible();
  } else {
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
    );
  }
  for (const route of ["/hosts", "/agents", "/providers", "/integrations", "/settings", "/catalogue"]) {
    await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-nav-style="plain"]')).toBeVisible();
    await expect(page.locator('img[src="/clawrium-logo.png"]')).toBeVisible();
    await expect(page.getByText("Agent fleet manager")).toBeVisible();
    await expect(page.getByText("Configuration")).toBeVisible();
    await expect(page.getByRole("link", { name: "GitHub" })).toHaveAttribute(
      "href",
      "https://github.com/ric03uec/clawrium",
    );
  }
  await page.goto(`${base}/hosts`);
  await page.screenshot({ path: "docs/evidence/1119-shell-expanded.png", fullPage: true });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.locator('[data-nav="collapsed"]')).toBeVisible();
  await page.screenshot({ path: "docs/evidence/1119-shell-collapsed.png", fullPage: true });
  await page.getByRole("link", { name: "Agents" }).click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.locator('[data-nav="collapsed"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "Expand sidebar" })).toBeVisible();
});

test("a signed-in browser follows host history across navigation", async ({ browser, page }) => {
  test.setTimeout(60_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const probe = process.env.CLAWRIUM_TEST_RAW_PROBE;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password, "requires isolated host-operation fixture");
  test.skip(!clawctl || !config || !project, "requires built clawctl fixture");
  const operationBodies: string[] = [];
  let tolerateInterruptionReadFailure = false;
  // Capture authenticated host JSON before it reaches page lifecycle. Reading
  // a Response after a later navigation can lose the underlying resource.
  await page.route("**/api/hosts/**", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    // The selected-step interruption intentionally tears down the connection.
    // Let the browser retry that transient read; only completed responses are
    // captured for the raw-fixture-leak assertion.
    try {
      const upstream = await route.fetch();
      const body = await upstream.body();
      operationBodies.push(body.toString("utf8"));
      await route.fulfill({ response: upstream, body });
    } catch {
      if (!tolerateInterruptionReadFailure) throw new Error("unexpected host-history route failure");
      await route.continue();
    }
  });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "ssh-target", exact: true }).click();
  const cli = (args: string[], input?: string) => execFileSync(clawctl!, args, { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, input, encoding: "utf8" });
  const clients = [{ name: "clawctl", logs: (host: string) => cli(["host", "logs", host]) }];
  const tracked = (id: string) => ({ host: "ssh-target", id, type: "initialize", startedLine: "workflow initialize started", succeededLine: "workflow initialize succeeded" });
  const assertRecord = (id: string, status: string) => expectOperationAcrossClients(page, clients, tracked(id), status);
  cli(["server", "set", base!]); cli(["sign-in", "--password-stdin"], password!);
  const fixture = (args: string[]) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
  fixture(["hold-operation", "ssh-target"]);
  try {
  const apiID = await page.evaluate(async () => (await (await fetch("/api/hosts/ssh-target/operations", { method: "POST", credentials: "same-origin" })).json()).id);
  const apiRow = page.locator(`[data-operation-id="${apiID}"]`);
  await expect(apiRow).toContainText(/initialize.*running/);
  await assertRecord(apiID, "running");
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    await secondPage.goto(`${base}/sign-in`);
    await secondPage.getByLabel("Password").fill(password!);
    await secondPage.getByRole("button", { name: "Sign in" }).click();
    await expect(secondPage).toHaveURL(/\/hosts$/);
    const health = await secondPage.evaluate(async () => (await (await fetch("/healthz")).json()).status);
    expect(health).toBe("healthy");
    await expect(secondPage.getByRole("button", { name: "ssh-target", exact: true })).toBeVisible();
    await expect(secondPage.getByRole("button", { name: "ssh-target-2", exact: true })).toBeVisible();
    await secondPage.getByRole("button", { name: "ssh-target", exact: true }).click();
    await expect(secondPage.locator(`[data-operation-id="${apiID}"]`)).toContainText(/initialize.*running/);
  } finally {
    await secondContext.close();
  }
  await apiRow.getByRole("button").click();
  const liveLog = page.getByRole("dialog", { name: "initialize operation log" });
  await expect(liveLog).toContainText(apiID);
  await expect(liveLog).toContainText("workflow initialize started");
  // Interrupt at the fixture's named hold point, then retry from the painted
  // browser. The shared ID assertion observes HTTP, clawctl, and the UI both
  // before and after the recovery instead of relying on operation order.
  const compose = composeArgs(project!);
  const restartKernel = () => {
    tolerateInterruptionReadFailure = true;
    execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" });
    execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  };
  const waitForKernel = async () => {
    await expect.poll(async () => page.evaluate(async () => {
      try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; }
    }), { timeout: 15_000 }).toBe("healthy");
    tolerateInterruptionReadFailure = false;
  };
  const retryFromBrowser = async () => {
    const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/hosts/ssh-target/operations") && r.status() === 202);
    await page.getByRole("button", { name: "Retry initialization" }).click();
    const retryID = ((await response).json() as Promise<{ id: string }>).then((body) => body.id);
    await expect(page.locator(`[data-operation-id="${await retryID}"]`)).toContainText(/initialize.*succeeded/, { timeout: 15_000 });
    await assertRecord(await retryID, "succeeded");
  };
  await interruptAndRetryAtSelectedStep({
    interrupt: restartKernel,
    waitForReady: waitForKernel,
    reopen: async () => { await page.goto(`${base}/hosts`); await openHostDetail(page, "ssh-target"); },
    assertInterrupted: async () => { await expect(apiRow).toContainText(/initialize.*interrupted/, { timeout: 15_000 }); await assertRecord(apiID, "interrupted"); },
    release: () => fixture(["release-operation", "ssh-target"]),
    retry: retryFromBrowser,
  });
  await page.keyboard.press("Escape");
  await page.goto(`${base}/settings`);
  await page.goto(`${base}/hosts`);
  await page.getByRole("button", { name: "ssh-target", exact: true }).click();
  await expect(page.locator(`[data-operation-id="${apiID}"]`)).toBeVisible();
  await expect(apiRow).toContainText(/initialize.*interrupted/);
  await assertRecord(apiID, "interrupted");
  const beforeCLI = await page.locator("[data-operation-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-operation-id")));
  const child = spawn(clawctl!, ["host", "initialize", "ssh-target"], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! } });
  const childDone = new Promise<void>((resolve, reject) => child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`clawctl exited ${code}`))));
  await expect(page.locator("[data-operation-id]")).toHaveCount(beforeCLI.length + 1, { timeout: 15000 });
  const cliID = await page.locator("[data-operation-id]").evaluateAll((rows, known) => rows.map((row) => row.getAttribute("data-operation-id")).find((id) => !known.includes(id))!, beforeCLI);
  const cliRow = page.locator(`[data-operation-id="${cliID}"]`);
  await expect(cliRow).toContainText(/initialize.*running/);
  await assertRecord(cliID, "running");
  await childDone;
  await expect(cliRow).toContainText(/initialize.*succeeded/);
  await assertRecord(cliID, "succeeded");
  await cliRow.getByRole("button").click();
  const cliLog = page.getByRole("dialog", { name: "initialize operation log" });
  await expect(cliLog).toContainText("workflow initialize succeeded");
  // Close only the nested operation-log dialog. Escape can race the dialog
  // stack and close the host detail that owns the retry action.
  await cliLog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(cliLog).toBeHidden();
  await expect(page.getByRole("dialog", { name: "ssh-target", exact: true })).toBeVisible();
  const uiStarted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/ssh-target/operations") && response.status() === 202);
  await page.getByRole("button", { name: "Retry initialization" }).click();
  const uiID = ((await (await uiStarted).json()) as { id: string }).id;
  await expect(page.locator(`[data-operation-id="${uiID}"]`)).toBeVisible({ timeout: 15_000 });
  const uiRow = page.locator(`[data-operation-id="${uiID}"]`);
  await expect(uiRow).toContainText(/initialize.*running/);
  await assertRecord(uiID, "running");
  await expect(uiRow).toContainText(/initialize.*succeeded/, { timeout: 15000 });
  await assertRecord(uiID, "succeeded");
  if (probe) {
    expect(operationBodies.length).toBeGreaterThan(0);
    expect(operationBodies.join("\n")).not.toContain(probe);
    await expect(page.locator("body")).not.toContainText(probe);
  }
  // This named terminal handoff is the precondition for the next serial case
  // using this same owned fixture and the same ssh-target host.
  await expect.poll(async () => page.evaluate(async () =>
    (await (await fetch("/api/hosts/ssh-target", { credentials: "same-origin" })).json()).host.actual_state,
  ), { timeout: 15_000 }).toBe("ready");
  } finally {
    // Covers acquisition, every intermediate assertion, and later client
    // checks so the shared host is handed back without a fixture hold.
    fixture(["release-operation", "ssh-target"]);
  }
});

test("a signed-in browser renders host queue, recovery, and failure history", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-operation fixture");
  const secondContext = await browser.newContext();
  const second = await secondContext.newPage();
  const signIn = async (view: typeof page, host: string) => {
    await view.goto(`${base}/sign-in`);
    await view.getByLabel("Password").fill(password!);
    const posted = view.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/auth/sign-in") && response.status() === 200);
    await view.getByRole("button", { name: "Sign in" }).click();
    await posted;
    await expect(view).toHaveURL(/\/hosts$/);
    await expect(view.getByRole("table")).toBeVisible();
    await expect(view.getByRole("button", { name: host, exact: true })).toBeVisible();
    await view.getByRole("button", { name: host, exact: true }).click();
  };
  const startPainted = async (view: typeof page, host: string) => {
    await expect(view.getByRole("dialog", { name: host, exact: true })).toBeVisible();
    const posted = view.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/hosts/${host}/operations`) && response.status() === 202);
    await view.getByRole("button", { name: "Retry initialization" }).click();
    const operation = await (await posted).json() as { id: string };
    await expect(view.locator(`[data-operation-id="${operation.id}"]`)).toBeVisible({ timeout: 15_000 });
    return operation.id;
  };
  await signIn(page, "ssh-target"); await signIn(second, "ssh-target-2");
  const first = await startPainted(page, "ssh-target"); const other = await startPainted(second, "ssh-target-2"); const queued = await startPainted(page, "ssh-target");
  await expect(page.locator(`[data-operation-id="${first}"]`)).toContainText(/initialize.*running/);
  await expect(second.locator(`[data-operation-id="${other}"]`)).toContainText(/initialize.*running/);
  await expect(page.locator(`[data-operation-id="${queued}"]`)).toContainText(/initialize.*waiting/);
  await expect(page.locator(`[data-operation-id="${queued}"]`)).toContainText(/initialize.*succeeded/, { timeout: 20_000 });
  const compose = composeArgs(project!);
  process.env.CLAWRIUM_OPERATION_LIMIT = "1"; execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" }); execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  await expect.poll(async () => page.evaluate(async () => { try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; } }), { timeout: 15_000 }).toBe("healthy");
  const running = await startPainted(page, "ssh-target"); const waiting = await startPainted(second, "ssh-target-2");
  await expect(second.locator(`[data-operation-id="${waiting}"]`)).toContainText(/initialize.*waiting/);
  execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" }); execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  await expect.poll(async () => page.evaluate(async () => { try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; } }), { timeout: 15_000 }).toBe("healthy");
  await expect(page.locator(`[data-operation-id="${running}"]`)).toContainText(/initialize.*interrupted/, { timeout: 15_000 });
  await expect(second.locator(`[data-operation-id="${waiting}"]`)).toContainText(/initialize.*succeeded/, { timeout: 20_000 });
  execFileSync("docker", [...compose, "stop", "ssh-target-2"], { stdio: "ignore" }); const failed = await startPainted(second, "ssh-target-2");
  await expect(second.locator(`[data-operation-id="${failed}"]`)).toContainText(/initialize.*failed/, { timeout: 20_000 });
  await second.locator(`[data-operation-id="${failed}"]`).getByRole("button").click();
  const failedLog = second.getByRole("dialog", { name: "initialize operation log" });
  await expect(failedLog).toContainText(failed);
  await expect(failedLog).toContainText("remote platform or health check failed");
  execFileSync("docker", [...compose, "up", "-d", "--wait", "ssh-target-2"], { stdio: "ignore" }); await secondContext.close();
});

test("a signed-in browser @host-initialize adds, verifies, initializes, and observes a host", async ({ page }) => {
  test.setTimeout(60_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-initialize fixture");
  const compose = composeArgs(project!);
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await page.screenshot({ path: test.info().outputPath("1125-hosts-add.png"), fullPage: true });
  await page.getByLabel("Host name").fill(""); await page.getByLabel("Host name").fill("browser-1121-host");
  await page.getByLabel("Address", { exact: true }).fill(""); await page.getByLabel("Address", { exact: true }).fill("ssh-target:2222");
  await page.getByLabel("SSH user").fill("clawrium");
  await page.getByLabel("Labels (JSON object)").fill('{"surface":"browser","issue":"1121"}');
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setup = await setupBlock(page);
  expect(setup).toBeTruthy();
  expect(setup).not.toMatch(/BEGIN (?:OPENSSH |RSA )?PRIVATE KEY/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base! });
  await page.getByRole("button", { name: "Copy setup block", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Setup block copied.");
  const copiedSetup = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedSetup.trimEnd() === setup.trimEnd()).toBe(true);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "sh", "-s"], { input: copiedSetup, encoding: "utf8" });
  await page.getByRole("button", { name: "Validate host" }).click();
  await expect(page.getByRole("status")).toHaveText("Host verified. Initialize when you are ready to register it.");
  const initialized = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/initialize") && response.status() === 202);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  const initializedBody = await (await initialized).json() as { operation?: { id?: string } };
  const initializeID = initializedBody.operation?.id;
  expect(initializeID).toEqual(expect.any(String));
  await expect(page.getByRole("dialog", { name: "browser-1121-host" }).getByRole("status")).toHaveText("Initialize operation started; following host readiness.");
  await expect.poll(async () => page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host.actual_state), { timeout: 20_000 }).toBe("ready");
  await page.keyboard.press("Escape");
  await page.screenshot({ path: test.info().outputPath("1125-hosts-list.png"), fullPage: true });
  await openHostDetail(page, "browser-1121-host");
  await page.screenshot({ path: test.info().outputPath("1125-hosts-detail.png"), fullPage: true });
  const state = page.getByLabel("Connectivity");
  await expect(state.locator(".ds-kv-item").filter({ hasText: "Desired state" })).toContainText("ready");
  await expect(state.locator(".ds-kv-item").filter({ hasText: "Actual state" })).toContainText("ready");
  await expect(page.locator(`[data-operation-id="${initializeID}"]`)).toContainText("initialize");
  await page.locator(`[data-operation-id="${initializeID}"]`).getByRole("button").click();
  await expect(page.getByRole("dialog").last()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1125-hosts-terminal.png"), fullPage: true });
  await page.keyboard.press("Escape");
  const apiHost = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  expect(apiHost).toMatchObject({ name: "browser-1121-host", kind: "host", address: "ssh-target:2222", labels: { surface: "browser", issue: "1121" }, desired_state: "ready", actual_state: "ready" });
  await page.goto(`${base}/settings`);
  await page.goto(`${base}/hosts`);
  await page.getByRole("button", { name: "browser-1121-host", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "browser-1121-host" })).toBeVisible();
  await expect(page.getByText("ready", { exact: true }).first()).toBeVisible();
});

test("a signed-in browser @host-initialize shows enrollment rejection reasons", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await page.getByLabel("Host name").fill("browser-1121-unreachable");
  await page.getByLabel("Address", { exact: true }).fill("missing-1121:22");
  await page.getByLabel("SSH user").fill("clawrium");
  await page.getByRole("button", { name: "Request setup block" }).click();
  await expect(page.getByTestId("host-setup-block")).toBeVisible();
  await page.getByRole("button", { name: "Validate host" }).click();
  await expect(page.getByRole("status")).toHaveText("host unreachable or setup block was not run");
});

test("a signed-in browser @host-initialize rejects a setup block that was not run", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  await openAddHost(page);
  const hostName = page.getByLabel("Host name");
  const address = page.getByLabel("Address", { exact: true });
  const sshUser = page.getByLabel("SSH user");
  await expect(hostName).toBeVisible();
  await hostName.fill("browser-1121-skipped-setup");
  await address.fill("ssh-target-2:2222");
  await sshUser.fill("clawrium");
  // Confirm hydration has retained the edited values before sending setup.
  await expect(hostName).toHaveValue("browser-1121-skipped-setup");
  await expect(address).toHaveValue("ssh-target-2:2222");
  await expect(sshUser).toHaveValue("clawrium");
  const setupPosted = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    response.url().endsWith("/api/hosts/setup"),
  );
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setupResponse = await setupPosted;
  expect(setupResponse.status()).toBe(201);
  const setup = await setupResponse.json() as { enrollment_id?: string; setup?: string };
  expect(setup.enrollment_id).toEqual(expect.any(String));
  expect(setup.setup).toEqual(expect.any(String));
  await expect(page.getByTestId("host-setup-block")).toBeVisible();
  await page.getByRole("button", { name: "Validate host" }).click();
  await expect(page.getByRole("status")).toHaveText("host unreachable or setup block was not run");
  await expect(page.getByLabel("Hosts")).not.toContainText("browser-1121-skipped-setup");
});

test("a signed-in browser @host-initialize rejects an unsupported platform with the observed platform", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-initialize fixture");
  const compose = composeArgs(project!);
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await page.getByLabel("Host name").fill("browser-1121-unsupported");
  await page.getByLabel("Address", { exact: true }).fill("ssh-unsupported:2222");
  await page.getByLabel("SSH user").fill("clawrium");
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setup = await setupBlock(page);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-unsupported", "sh", "-s"], { input: setup!, encoding: "utf8" });
  await page.getByRole("button", { name: "Validate host" }).click();
  await expect(page.getByRole("status")).toHaveText("unsupported platform found ubuntu/aarch64; supported platforms: ubuntu/x86_64");
  await expect(page.getByLabel("Hosts")).not.toContainText("browser-1121-unsupported");
});

test("a signed-in browser @host-initialize rejects a duplicate host name", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!);
  const signedIn = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/auth/sign-in") && response.status() === 200);
  await page.getByRole("button", { name: "Sign in" }).click(); await signedIn; await expect(page).toHaveURL(/\/hosts$/); await expect(page.getByLabel("Hosts")).toBeVisible();
  await openAddHost(page);
  await page.getByLabel("Host name").fill("browser-1121-host");
  await page.getByLabel("Address", { exact: true }).fill("ssh-target:2222");
  await page.getByLabel("SSH user").fill("clawrium");
  const duplicate = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/setup") && response.status() === 409);
  await page.getByRole("button", { name: "Request setup block" }).click(); await duplicate;
  await expect(page.getByRole("status")).toHaveText("host name already exists");
});

test("a signed-in browser @host-initialize retries an initialized host without changing its identity", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "browser-1121-host", exact: true }).click();
  const before = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  await page.getByRole("button", { name: "Retry initialization" }).click();
  await expect(page.getByRole("status")).toHaveText("Retry operation started; following host readiness.");
  await expect.poll(async () => page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host.actual_state), { timeout: 20_000 }).toBe("ready");
  const after = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  expect(after).toMatchObject({ id: before.id, address: before.address, platform: before.platform, labels: before.labels, desired_state: "ready", actual_state: "ready" });
});

test("a signed-in browser @host-initialize refuses a changed machine identity", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-initialize fixture");
  const fixture = (args: string[]) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await page.getByLabel("Host name").fill("browser-1121-identity"); await page.getByLabel("Address", { exact: true }).fill("ssh-identity:2222"); await page.getByLabel("SSH user").fill("clawrium");
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setup = await setupBlock(page);
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-identity", "sh", "-s"], { input: setup!, encoding: "utf8" });
  await page.getByRole("button", { name: "Validate host" }).click(); await expect(page.getByRole("status")).toHaveText("Host verified. Initialize when you are ready to register it.");
  fixture(["set-machine-id", "ssh-identity", "fixture-machine-two"]);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("machine identity changed at this address; refusing to operate");
  await expect(page.getByLabel("Hosts")).not.toContainText("browser-1121-identity");
});

test("a signed-in browser @host-initialize recovers a real preparation failure", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-initialize fixture");
  const fixture = (args: string[]) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
  const compose = composeArgs(project!);
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await page.getByLabel("Host name").fill("browser-1121-failing"); await page.getByLabel("Address", { exact: true }).fill("ssh-failing:2222"); await page.getByLabel("SSH user").fill("clawrium");
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setup = await setupBlock(page);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-failing", "sh", "-s"], { input: setup!, encoding: "utf8" });
  await page.getByRole("button", { name: "Validate host" }).click(); fixture(["block-prepare", "ssh-failing", "clawrium"]);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  await expect(page.locator("[data-operation-id]").filter({ hasText: /initialize.*failed/ })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("alert")).toContainText(/initialize failed: .+/);
  fixture(["clear-prepare-block", "ssh-failing", "clawrium"]);
  await page.getByRole("button", { name: "Retry initialization" }).click();
  await expect(page.locator(".ds-kv-item").filter({ has: page.locator("dt", { hasText: /^Actual state$/ }) }).locator("dd")).toHaveText("ready", { timeout: 20_000 });
});

test("a signed-in browser @host-initialize reads a GUI-created host consistently through HTTP and clawctl", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL; const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password || !clawctl || !config || !base, "requires isolated host-initialize fixture and built clawctl");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "browser-1121-host", exact: true }).click();
  await expectConnectivityAddress(page, "browser-1121-host", "ssh-target:2222");
  const http = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const cli = execFileSync(clawctl!, ["host", "describe", "browser-1121-host"], { env, encoding: "utf8" });
  expect(http).toMatchObject({ name: "browser-1121-host", address: "ssh-target:2222", platform: "ubuntu/x86_64", desired_state: "ready", actual_state: "ready", labels: { surface: "browser", issue: "1121" } });
  expect(cli).toContain("Name: browser-1121-host"); expect(cli).toContain("Address: ssh-target:2222"); expect(cli).toContain("Platform: ubuntu/x86_64"); expect(cli).toContain("Labels: issue=1121, surface=browser");
});

test("a signed-in browser @host-initialize renders an HTTP-created host", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT; const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL; const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password || !project || !clawctl || !config, "requires isolated host-initialize fixture and built clawctl");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  const setup = await page.evaluate(async () => await (await fetch("/api/hosts/setup", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "http-1121-host", address: "ssh-target:2222", user: "clawrium", labels: { origin: "http" } }) })).json());
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "sh", "-s"], { input: setup.setup, encoding: "utf8" });
  const statuses = await page.evaluate(async (s) => {
    const validate = await fetch("/api/hosts/http-1121-host/validate", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enrollment_id: s.enrollment_id }) });
    const initialize = await fetch("/api/hosts/http-1121-host/initialize", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enrollment_id: s.enrollment_id }) });
    return [validate.status, initialize.status];
  }, setup);
  expect(statuses).toEqual([200, 202]);
  await expect.poll(async () => page.evaluate(async () => (await (await fetch("/api/hosts/http-1121-host", { credentials: "same-origin" })).json()).host.actual_state), { timeout: 20_000 }).toBe("ready");
  execFileSync(clawctl!, ["server", "set", base!], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, input: password!, encoding: "utf8" });
  const described = execFileSync(clawctl!, ["host", "describe", "http-1121-host"], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, encoding: "utf8" });
  expect(described).toContain("Address: ssh-target:2222"); expect(described).toContain("Platform: ubuntu/x86_64"); expect(described).toContain("Actual state: ready"); expect(described).toContain("Labels: origin=http");
  await page.getByRole("button", { name: "http-1121-host", exact: true }).click();
  await expectConnectivityAddress(page, "http-1121-host", "ssh-target:2222");
});

test("a signed-in browser @host-initialize renders a clawctl-created host", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT; const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL; const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password || !project || !clawctl || !config, "requires isolated host-initialize fixture and built clawctl");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" }); execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const created = execFileSync(clawctl!, ["host", "create", "cli-1121-host", "ssh-target-2:2222", "--user", "clawrium", "--label", "origin=cli"], { env, encoding: "utf8" });
  const enrollment = created.match(/^Enrollment ID: (.+)$/m)?.[1]; const setup = created.split(/^Run this setup block on .+$/m)[1]?.split(/^Enrollment ID: /m)[0]?.trim();
  expect(enrollment).toBeTruthy(); expect(setup).toBeTruthy();
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "sh", "-s"], { input: setup!, encoding: "utf8" });
  execFileSync(clawctl!, ["host", "validate", "cli-1121-host", enrollment!], { env, encoding: "utf8" }); execFileSync(clawctl!, ["host", "initialize", "cli-1121-host", enrollment!], { env, encoding: "utf8" });
  const described = execFileSync(clawctl!, ["host", "describe", "cli-1121-host"], { env, encoding: "utf8" });
  expect(described).toContain("Address: ssh-target-2:2222"); expect(described).toContain("Platform: ubuntu/x86_64"); expect(described).toContain("Actual state: ready");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click(); await expect(page).toHaveURL(/\/hosts$/);
  await page.getByRole("button", { name: "cli-1121-host", exact: true }).click(); await expectConnectivityAddress(page, "cli-1121-host", "ssh-target-2:2222");
  const http = await page.evaluate(async () => (await (await fetch("/api/hosts/cli-1121-host", { credentials: "same-origin" })).json()).host);
  expect(http).toMatchObject({ name: "cli-1121-host", address: "ssh-target-2:2222", platform: "ubuntu/x86_64", desired_state: "ready", actual_state: "ready", labels: { origin: "cli" } });
});

test("@host-update a signed-in browser updates, repairs, and safely rotates a host across HTTP and clawctl", async ({ page }) => {
  test.setTimeout(120_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires the owned host-operation browser fixture");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  const fixture = (args: string[], input?: string) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, input, encoding: "utf8" });
  const read = async (host: string) => page.evaluate(async (name) => (await (await fetch(`/api/hosts/${encodeURIComponent(name)}`, { credentials: "same-origin" })).json()).host, host);
  const waitOperation = async (host: string, id: string, status: string) => {
    await expect.poll(async () => (await read(host)).operations?.find((operation: { id: string }) => operation.id === id)?.status, { timeout: 30_000 }).toBe(status);
    return (await read(host)).operations.find((operation: { id: string }) => operation.id === id);
  };
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/hosts$/);
  await openAddHost(page);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  // Provision a test-owned host through the literal GUI so no previous test's
  // connection snapshot or identity pin becomes an input to this acceptance.
  await page.getByLabel("Host name").fill("browser-1123-source");
  await page.getByLabel("Address", { exact: true }).fill("ssh-target:2222");
  await page.getByLabel("SSH user").fill("clawrium");
  await page.getByLabel("Labels (JSON object)").fill('{"origin":"setup"}');
  await page.getByRole("button", { name: "Request setup block" }).click();
  const setup = await setupBlock(page);
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target", "sh", "-s"], { input: setup!, encoding: "utf8" });
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "sh", "-s"], { input: setup!, encoding: "utf8" });
  fixture(["set-machine-id", "ssh-target", "browser-1123-target-one"]);
  fixture(["set-machine-id", "ssh-target-2", "browser-1123-target-two"]);
  await page.getByRole("button", { name: "Validate host", exact: true }).click();
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  await expect.poll(async () => (await read("browser-1123-source"))?.actual_state, { timeout: 30_000 }).toBe("ready");
  await expect(page.getByRole("dialog", { name: "browser-1123-source", exact: true })).toBeVisible();

  // A same-machine address, name, and label edit originates in the painted UI.
  const beforeMetadata = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-source/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string }>;
  await page.getByLabel("New host name (optional)").fill("browser-1123-host");
  await page.getByLabel("New address (optional)").fill("ssh-target-alias:2222");
  await page.getByLabel("Replacement labels (JSON object, optional)").fill('{"origin":"gui","issue":"1123"}');
  await page.getByRole("button", { name: "Save host changes" }).click();
  await expect(page.getByRole("status")).toHaveText("Host updated.");
  const gui = await read("browser-1123-host");
  expect(gui).toMatchObject({ name: "browser-1123-host", address: "ssh-target-alias:2222", labels: { origin: "gui", issue: "1123" } });
  expect(JSON.parse(execFileSync(clawctl!, ["host", "describe", "browser-1123-host", "--json"], { env, encoding: "utf8" })).host).toMatchObject({ name: gui.name, address: gui.address, labels: gui.labels });

  // Metadata edits are durable operations too: open the literal terminal,
  // reload, and prove the same type/status record remains attached to the host.
  await expect.poll(async () => {
    const operations = await page.evaluate(async () =>
      (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
    ) as Array<{ id: string; type: string; status: string; lines?: string[] }>;
    return operations.find((operation) => !beforeMetadata.some((before) => before.id === operation.id));
  }, { timeout: 15_000 }).toMatchObject({ id: expect.any(String), type: expect.any(String), status: "succeeded" });
  const metadataRecord = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string; type: string; status: string; lines?: string[] }>;
  const metadataLog = metadataRecord.find((operation) => !beforeMetadata.some((before) => before.id === operation.id))!;
  expect(metadataLog.type).toBe("update");
  expect(metadataLog.lines?.length).toBeGreaterThan(0);
  await page.locator(`[data-operation-id="${metadataLog.id}"]`).getByRole("button").click();
  const metadataLogDialog = page.getByRole("dialog", { name: metadataLog.type + " operation log" });
  await expect(metadataLogDialog).toContainText(metadataLog.lines![0]);
  await metadataLogDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "browser-1123-host", exact: true })).toBeVisible();
  await page.reload();
  await openHostDetail(page, "browser-1123-host");
  await expect(page.locator(`[data-operation-id="${metadataLog.id}"]`)).toContainText(metadataLog.status);

  const beforeCheck = metadataRecord.map((operation) => operation.id);
  await page.getByRole("button", { name: "Check host", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Host check completed.");
  await expect.poll(async () => {
    const operations = await page.evaluate(async () =>
      (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
    ) as Array<{ id: string; type: string; status: string; lines?: string[] }>;
    return operations.find((operation) => !beforeCheck.includes(operation.id));
  }, { timeout: 30_000 }).toMatchObject({ id: expect.any(String), type: expect.any(String), status: "succeeded" });
  const checkLogs = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string; type: string; status: string; lines?: string[] }>;
  const checkLog = checkLogs.find((operation) => !beforeCheck.includes(operation.id))!;
  expect(checkLog.type).toBe("check");
  expect(checkLog.lines?.length).toBeGreaterThan(0);
  await page.locator(`[data-operation-id="${checkLog.id}"]`).getByRole("button").click();
  const checkLogDialog = page.getByRole("dialog", { name: checkLog.type + " operation log" });
  await expect(checkLogDialog).toContainText(checkLog.lines![0]);
  await checkLogDialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "browser-1123-host", exact: true })).toBeVisible();

  const paintedLabels = () => page.evaluate(() => ({
    path: location.pathname,
    dialogs: Array.from(document.querySelectorAll('[role="dialog"] h2'), h => h.textContent),
    labels: Array.from(document.querySelectorAll("dt")).find(d => d.textContent === "Labels")?.nextElementSibling?.textContent,
  }));
  // HTTP and clawctl changes are immediately painted by the same signed-in page.
  const http = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1123-host", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ labels: { origin: "http", issue: "1123" } }) })).json()).host);
  expect(http.labels).toEqual({ origin: "http", issue: "1123" });
  await expect.poll(paintedLabels).toMatchObject({ path: "/hosts", dialogs: ["browser-1123-host"], labels: "issue=1123, origin=http" });
  execFileSync(clawctl!, ["host", "edit", "browser-1123-host", "--label", "origin=cli"], { env, encoding: "utf8" });
  expect((await read("browser-1123-host")).labels).toEqual({ origin: "cli", issue: "1123" });
  await expect.poll(paintedLabels).toMatchObject({ path: "/hosts", dialogs: ["browser-1123-host"], labels: "issue=1123, origin=cli" });

  // A different pinned identity requires a typed name; cancelling and rejecting leave the durable host alone.
  await page.getByLabel("New address (optional)").fill("ssh-target-2:2222");
  await page.getByRole("button", { name: "Save host changes" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm machine identity" })).toBeVisible();
  await expect(page.getByText("Proposed address: ssh-target-2:2222", { exact: true })).toBeVisible();
  const before = await read("browser-1123-host");
  await page.getByRole("button", { name: "Cancel update" }).click();
  expect(await read("browser-1123-host")).toMatchObject({ address: before.address, labels: before.labels });
  await page.getByRole("button", { name: "Save host changes" }).click();
  await page.getByLabel("Current host name").fill("wrong-name");
  await page.getByRole("button", { name: "Confirm intended machine" }).click();
  await expect(page.getByRole("dialog", { name: "Confirm machine identity" }).getByRole("alert")).toContainText("Type browser-1123-host exactly");
  expect(await read("browser-1123-host")).toMatchObject({ address: before.address, labels: before.labels });
  await page.getByLabel("Current host name").fill("browser-1123-host");
  await page.getByRole("button", { name: "Confirm intended machine" }).click();
  await expect(page.getByRole("status")).toHaveText("Host updated.");
  expect(await read("browser-1123-host")).toMatchObject({ address: "ssh-target-2:2222", labels: { origin: "cli", issue: "1123" } });

  fixture(["remove-managed-state", "ssh-target-2"]);
  const reinitialize = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/reinitialize") && response.status() === 202);
  await page.getByRole("button", { name: "Reinitialize host" }).click();
  await expect(page.getByRole("status")).toContainText("Reinitialize operation started");
  const { id: reinitializeID } = await (await reinitialize).json() as { id: string };
  await expect(waitOperation("browser-1123-host", reinitializeID, "succeeded")).resolves.toMatchObject({ actual_state: { configuration: "initialized" } });
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "test", "-s", "/home/clawrium/.config/clawrium/host-state.json"]);
  expect(execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "stat", "-c", "%a", "/home/clawrium/.config/clawrium/host-state.json"], { encoding: "utf8" }).trim()).toBe("600");

  const keyDir = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  try {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", `${keyDir}/unrelated`], { encoding: "utf8" });
    fixture(["add-authorized-key", "ssh-target-2", "clawrium"], execFileSync("cat", [`${keyDir}/unrelated.pub`], { encoding: "utf8" }));
    const rotateSuccess = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/rotate-key") && response.status() === 202);
    await page.getByRole("button", { name: "Rotate SSH key" }).click();
    await expect(page.getByRole("status")).toContainText("SSH key rotation operation started");
    const { id: rotatedID } = await (await rotateSuccess).json() as { id: string };
    const rotated = await waitOperation("browser-1123-host", rotatedID, "succeeded");
    expect(rotated).toMatchObject({ actual_state: { new_key: "works", old_key: "retired", rotation: "complete" } });
    fixture(["install-retire-barrier"]);
    const rotatePartial = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/rotate-key") && response.status() === 202);
    await page.getByRole("button", { name: "Rotate SSH key" }).click();
    const { id: partialID } = await (await rotatePartial).json() as { id: string };
    fixture(["wait-retire-barrier"]);
    fixture(["block-authorized-key-writes", "ssh-target-2", "clawrium"]);
    fixture(["release-retire-barrier"]);
    const partial = await waitOperation("browser-1123-host", partialID, "failed");
    expect(partial).toMatchObject({ actual_state: { new_key: "works", rotation: "incomplete" } });
    const partialRow = page.locator(`[data-operation-id="${partialID}"]`);
    await expect(partialRow).toContainText("failed");
    await partialRow.getByRole("button").click();
    const partialLog = page.getByRole("dialog", { name: "rotate-key operation log" });
    await expect(partialLog).toContainText(partialID);
    await expect(partialLog).toContainText("new managed key works; prior managed key retirement is incomplete");
    const visible = await page.locator("body").innerText();
    expect(visible).not.toMatch(/\/var\/lib\/clawrium|BEGIN OPENSSH PRIVATE KEY|ssh-ed25519 AAAA/);
  } finally {
    fixture(["allow-authorized-key-writes", "ssh-target-2", "clawrium"]);
    fixture(["remove-retire-barrier"]);
    execFileSync("rm", ["-rf", keyDir]);
  }
});
