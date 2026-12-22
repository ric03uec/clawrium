import { expect, test, type Page, type Locator } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { composeArgs, openHostDetail } from "./browser-fixture";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
test.skip(!base, "requires the isolated browser server");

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
