import { expect, test, type Page, type Locator } from "@playwright/test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { composeArgs, pickerChoices } from "./browser-fixture";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
const env = {
  ...process.env,
  CLAWRIUM_CONFIG_DIR: process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR,
};
const host = "sandbox-browser-host";
const tags = "@sandbox-1145 @sandbox-1148 @sandbox-1150";
const guiID = "gui-browser-sandbox";
const httpID = "http-browser-sandbox";
const cliID = "cli-browser-sandbox";
test.skip(
  !base || !password || !clawctl || !project || !env.CLAWRIUM_CONFIG_DIR,
  "requires the owned authenticated browser fixture",
);

function cli(...args: string[]) {
  return execFileSync(clawctl!, args, { env, encoding: "utf8" });
}
function assertPublicPayload(value: unknown) {
  const privateFields: string[] = [];
  function inspect(item: unknown, path: string) {
    if (
      typeof item === "string" &&
      /-----BEGIN [^-]*PRIVATE KEY-----/.test(item)
    )
      privateFields.push(path);
    if (!item || typeof item !== "object") return;
    for (const [key, child] of Object.entries(item)) {
      const field = `${path}.${key}`;
      if (
        /private[_-]?key|ciphertext|identity[_-]?path|encryption[_-]?key/i.test(
          key,
        )
      )
        privateFields.push(field);
      else inspect(child, field);
    }
  }
  inspect(value, "response");
  expect(privateFields).toEqual([]);
}
async function signIn(page: Page) {
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/, { timeout: 15_000 });
}
async function record(page: Page, id: string) {
  const response = await page.request.get(
    `${base}/api/sandboxes/${encodeURIComponent(id)}`,
  );
  expect(response.ok()).toBe(true);
  const body = await response.json();
  assertPublicPayload(body);
  return body.sandbox;
}
async function detail(page: Page, id: string, tab: string) {
  await page.goto(`${base}/sandboxes/${encodeURIComponent(id)}/${tab}/`);
  await expect(
    page.locator(`[data-i7n-name="sandboxes.tab.${tab}"]`),
  ).toHaveAttribute("aria-current", "page");
}
async function capture(page: Page, name: string, subject?: Locator) {
  const directory = process.env.CLAWRIUM_SANDBOX_EVIDENCE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const original = page.viewportSize();
  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    if (subject) await subject.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(
        directory,
        `${name}-${viewport.width === 390 ? "narrow" : "desktop"}.png`,
      ),
      animations: "disabled",
    });
  }
  if (original) await page.setViewportSize(original);
}
async function captureHost(page: Page, name: string, subject?: Locator) {
  const directory = process.env.CLAWRIUM_HOST_EVIDENCE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const original = page.viewportSize();
  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    if (subject) await subject.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: join(
        directory,
        `${name}-${viewport.width === 390 ? "narrow" : "desktop"}.png`,
      ),
      animations: "disabled",
    });
  }
  if (original) await page.setViewportSize(original);
}
async function hostDetail(page: Page, tab: "overview" | "sandboxes" | "logs" = "sandboxes") {
  await page.goto(`${base}/hosts/${encodeURIComponent(host)}/${tab}/`);
  await expect(
    page.locator(`[data-i7n-name="hosts.tab.${tab}"]`),
  ).toHaveAttribute("aria-current", "page");
}
function hostSandboxRow(page: Page, id: string) {
  return page
    .locator('[data-i7n-name="hosts.table.sandboxes.table"]')
    .getByRole("row")
    .filter({ hasText: id });
}
function hostRow(page: Page) {
  return page
    .locator('[data-i7n-name="sandboxes.hosts.table"]')
    .getByRole("row")
    .filter({ hasText: host });
}
async function showDetails(page: Page) {
  // An accepted operation opens the card itself; then there is nothing to press.
  const open = hostRow(page).getByRole("button", { name: /^(View|Hide) details of / });
  await expect(open).toBeVisible();
  if ((await open.innerText()) === "View details") await open.click();
}
// The host card's log marks the step that failed, and the one still running.
const steps = (card: Locator, result: "failed" | "running") => card.locator(`[data-result="${result}"]`);
async function picker(page: Page) {
  await page
    .getByRole("button", { name: "Install on host", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}
async function installWithPicker(page: Page, id: string) {
  const dialog = await picker(page);
  const search = dialog.getByRole("searchbox");
  await expect(
    pickerChoices(dialog)
      .filter({ has: dialog.page().getByText("ssh-target", { exact: true }) }),
  ).toHaveCount(0);
  await search.fill("not-a-fixture-host");
  await expect(pickerChoices(dialog)).toHaveCount(0);
  await search.fill(host);
  const option = pickerChoices(dialog).filter({ hasText: host });
  await expect(option).toHaveCount(1);
  await option.click();
  await capture(page, "picker", dialog);
  const accepted = page.waitForResponse(
    (res) =>
      res.request().method() === "POST" &&
      res.url().endsWith(`/api/sandboxes/${id}/install`),
  );
  await dialog.getByRole("button", { name: "Install", exact: true }).click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  return (await response.json()).operation.id as string;
}

test(`Create and inspect sandboxes on their own pages ${tags}`, async ({
  page,
}) => {
  await signIn(page);
  cli("server", "set", base!);
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], {
    env,
    input: password!,
    encoding: "utf8",
  });
  await page.goto(`${base}/sandboxes`);
  const table = page.locator('[data-i7n-name="sandboxes.list.table"]');
  await expect(table).toBeVisible();
  // Host-list polling also reads this endpoint for sandbox counts. Wait until
  // the Sandboxes document is rendered, then inspect its own next poll rather
  // than a response attached to the document we just left.
  const listLoaded = page.waitForResponse(
    (response) => response.url().endsWith("/api/sandboxes") && response.ok(),
  );
  assertPublicPayload(await (await listLoaded).json());
  const created = await page.request.post(`${base}/api/sandboxes`, {
    data: {
      name: httpID,
      description: "HTTP origin",
      labels: { origin: "http" },
      max_install_count: 2,
    },
  });
  expect(created.status()).toBe(201);
  expect(
    cli(
      "sandbox",
      "create",
      cliID,
      "--description",
      "CLI origin",
      "--label",
      "origin=cli",
      "--max-install-count",
      "4",
    ),
  ).toContain(`Name: ${cliID}`);
  await expect(table.getByRole("row").filter({ hasText: cliID })).toBeVisible();
  await page
    .getByRole("button", { name: "Create sandbox", exact: true })
    .click();
  await expect(page).toHaveURL(/\/sandboxes\/new\/?$/);
  await expect(
    page.getByLabel("Max install count", { exact: true }),
  ).toHaveAttribute("placeholder", /3/);
  await capture(page, "create", page.getByLabel("Name", { exact: true }));
  await page.getByLabel("Name", { exact: true }).fill(guiID);
  await page.getByLabel(/^Description/).fill("GUI origin");
  await page.getByLabel("Max install count", { exact: true }).fill("0");
  await page
    .getByRole("button", { name: "Create sandbox and continue", exact: true })
    .click();
  expect(
    await page
      .getByLabel("Max install count", { exact: true })
      .evaluate((input: HTMLInputElement) => input.validationMessage),
  ).not.toBe("");
  expect(
    (await page.request.get(`${base}/api/sandboxes/${guiID}`)).status(),
  ).toBe(404);
  await page.getByLabel("Max install count", { exact: true }).fill("5");
  await page
    .getByRole("button", { name: "Create sandbox and continue", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp("/sandboxes/new/\\?step=agent&sandbox=" + guiID + "$"),
  );
  await page.getByRole("button", { name: "Finish later", exact: true }).click();
  await expect(page).toHaveURL(
    new RegExp("/sandboxes/" + guiID + "/overview/?$"),
  );
  // Labels are edited with the description, not on the create page.
  await page.getByRole("button", { name: "Edit description", exact: true }).click();
  const labelled = page.getByRole("dialog", { name: "Edit description and labels" });
  await labelled.getByLabel("Label 1 key").fill("origin");
  await labelled.getByLabel("Label 1 value").fill("gui");
  await labelled.getByRole("button", { name: "Save", exact: true }).click();
  await expect(labelled).toBeHidden();
  for (const [id, description, origin, maximum] of [
    [guiID, "GUI origin", "gui", 5],
    [cliID, "CLI origin", "cli", 4],
    [httpID, "HTTP origin", "http", 2],
  ] as const) {
    await page.goto(`${base}/sandboxes`);
    const item = table.getByRole("row").filter({ hasText: id });
    await expect(item).toContainText(String(maximum));
    await item.click();
    await expect(page).toHaveURL(
      new RegExp("/sandboxes/" + id + "/overview/?$"),
    );
    const saved = await record(page, id);
    expect(saved).toMatchObject({
      name: id,
      identifier: id,
      description,
      labels: { origin },
      max_install_count: maximum,
    });
    expect(saved.key_generated_at).toBe(saved.created_at);
    await expect(page.locator("main")).toContainText(description);
    await expect(
      page.locator('[data-i7n-name="sandboxes.key-value-list.details"]'),
    ).toContainText(saved.key_fingerprint);
    await expect(
      page.locator('[data-i7n-name="sandboxes.key-value-list.details"]'),
    ).toContainText(saved.user);
    const printed = cli("sandbox", "describe", id);
    for (const expected of [
      id,
      description,
      "origin=" + origin,
      `Max install count: ${maximum}`,
      saved.key_fingerprint,
    ])
      expect(printed).toContain(expected);
  }
  await capture(
    page,
    "overview",
    page.locator('[data-i7n-name="sandboxes.detail.summary"]'),
  );
  await page.goto(`${base}/sandboxes`);
  await expect(
    table.getByRole("row").filter({ hasText: httpID }),
  ).toBeVisible();
  await capture(page, "list", table);
  cli("sandbox", "create", "new");
  await detail(page, "new", "overview");
  await expect(
    page.locator('[data-i7n-name="sandboxes.key-value-list.details"]'),
  ).toContainText("claw-new");
  await page.getByRole("link", { name: "All sandboxes" }).click();
  await page.goBack();
  await expect(page).toHaveURL(/\/sandboxes\/new\/overview\/?$/);
  await page.goto(`${base}/sandboxes/missing-fixture-sandbox/overview/`);
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "Sandbox not found",
  );
  for (const route of ["integrations"]) {
    await page.goto(`${base}/${route}/`);
    await expect(page.locator("main")).toContainText("Integrations come later.");
  }
});

// A shell on the installed pair runs as the sandbox user, and the host history
// keeps that a terminal was opened, never what was typed or shown.
async function useTerminal(page: Page, id: string) {
  const user = (await record(page, id)).user as string;
  await hostRow(page).getByRole("button", { name: `SSH to ${host}` }).click();
  const status = page.getByRole("status").filter({ hasText: /connect/i });
  await expect(status).toHaveText("Connected", { timeout: 15_000 });
  await page.locator(".xterm-helper-textarea").pressSequentially("echo \"as $(id -un)\"\n");
  await expect(page.locator(".xterm-rows")).toContainText(`as ${user}`);
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(status).toContainText("Disconnected");

  await hostDetail(page, "logs");
  const session = page.locator("[data-operation-id]").filter({ hasText: "Terminal session" });
  await expect(session).toHaveCount(1);
  await session.getByRole("button", { name: /^Log of Terminal session/ }).click();
  await expect(session).toContainText("terminal closed");
  await expect(session).not.toContainText(`as ${user}`);
}

test(`Install with the searchable picker and follow all three client origins ${tags}`, async ({
  page,
}) => {
  // Three real installs, each of which may take as long as its own wait.
  test.setTimeout(120_000);
  await signIn(page);
  const setup = await page.request.post(`${base}/api/hosts/setup`, {
    data: {
      name: host,
      address: "ssh-target:2222",
      user: "clawrium",
      labels: { fixture: "sandbox-browser" },
    },
  });
  expect(setup.ok()).toBe(true);
  const enrollment = await setup.json();
  execFileSync(
    "docker",
    [...composeArgs(project!), "exec", "-T", "ssh-target", "bash", "-s"],
    { input: enrollment.setup, encoding: "utf8" },
  );
  const hostURL = `${base}/api/hosts/${host}`;
  const input = { data: { enrollment_id: enrollment.enrollment_id } };
  expect((await page.request.post(hostURL + "/validate", input)).ok()).toBe(
    true,
  );
  const initialization = await page.request.post(
    hostURL + "/initialize",
    input,
  );
  expect(initialization.status()).toBe(202);
  const initialized = (await initialization.json()).operation;
  expect(
    await (
      await page.request.get(`${hostURL}/logs/${initialized.id}/follow`)
    ).text(),
  ).toContain("event: complete");
  expect((await (await page.request.get(hostURL)).json()).host.readiness).toBe(
    "ready",
  );

  // The verifier enrolls a separate inventory record for its SSH target.
  // Only the host initialized through the operator flow is ready for installation.
  const fixtureInventory = await page.request.get(`${base}/api/hosts`);
  expect(fixtureInventory.ok()).toBe(true);
  expect((await fixtureInventory.json()).hosts).toContainEqual(
    expect.objectContaining({ name: "ssh-target", readiness: "unknown" }),
  );
  await detail(page, httpID, "hosts");
  await page.setViewportSize({ width: 390, height: 844 });
  const operationID = await installWithPicker(page, httpID);
  const guiOperation = page.locator(`[data-operation-id="${operationID}"]`);
  await expect(guiOperation).toContainText("installing", { timeout: 15_000 });
  await expect(guiOperation).toContainText("installed", { timeout: 30_000 });
  await expect(steps(guiOperation, "failed")).toHaveCount(0);
  expect(cli("sandbox", "logs", httpID, "--host", host)).toContain(
    `${operationID} succeeded`,
  );
  const result = await page.request.get(
    `${base}/api/sandboxes/${httpID}/logs`,
    { params: { host } },
  );
  expect((await result.json()).operations).toContainEqual(
    expect.objectContaining({
      id: operationID,
      status: "succeeded",
      host,
      lines: expect.arrayContaining(["sandbox install succeeded"]),
    }),
  );
  await expect(hostRow(page)).toContainText("installed");
  await expect(hostRow(page)).toContainText("ssh-target:2222");
  await capture(page, "hosts", hostRow(page));
  await useTerminal(page, httpID);
  await detail(page, httpID, "hosts");
  const candidates = await picker(page);
  await expect(
    pickerChoices(candidates).filter({ hasText: host }),
  ).toHaveCount(0);
  await candidates.getByRole("button", { name: "Cancel" }).click();
  cli("sandbox", "edit", httpID, "--max-install-count", "1");
  const atLimit = await picker(page);
  await expect(atLimit).toContainText(/max install count|limit/i);
  await expect(pickerChoices(atLimit)).toHaveCount(0);
  await atLimit.getByRole("button", { name: "Cancel" }).click();
  cli("sandbox", "edit", httpID, "--max-install-count", "2");

  await detail(page, guiID, "hosts");
  const stalePicker = await picker(page);
  await stalePicker.getByRole("searchbox").fill(host);
  await pickerChoices(stalePicker).filter({ hasText: host }).click();
  const installUrl = `${base}/api/sandboxes/${guiID}/install`;
  // Hold the browser submission until a competing real HTTP client has booked the pair.
  let httpOp = "";
  await page.route(
    installUrl,
    async (route) => {
      const accepted = await page.request.post(installUrl, { data: { host } });
      expect(accepted.status()).toBe(202);
      httpOp = (await accepted.json()).operation.id;
      await route.continue();
    },
    { times: 1 },
  );
  const declined = page.waitForResponse(
    (r) => r.url() === installUrl && r.request().method() === "POST",
  );
  await stalePicker
    .getByRole("button", { name: "Install", exact: true })
    .click();
  const conflict = await declined;
  expect(conflict.ok()).toBe(false);
  const reason = (await conflict.json()).error;
  expect(reason).toMatch(/already|running/i);
  await expect(stalePicker).toContainText(reason);
  await stalePicker.getByRole("button", { name: "Cancel" }).click();
  await showDetails(page);
  await expect(page.locator(`[data-operation-id="${httpOp}"]`)).toContainText(
    "installed",
    { timeout: 30_000 },
  );
  expect(cli("sandbox", "logs", guiID, "--host", host)).toContain(
    `${httpOp} succeeded`,
  );

  const sandbox = await record(page, cliID);
  execFileSync("docker", [
    ...composeArgs(project!),
    "exec",
    "-T",
    "ssh-target",
    "useradd",
    "--create-home",
    sandbox.user,
  ]);
  const failed = spawnSync(
    clawctl!,
    ["sandbox", "install", cliID, "--host", host],
    { env, encoding: "utf8", timeout: 30_000 },
  );
  expect(failed.error).toBeUndefined();
  expect(failed.status).not.toBeNull();
  expect(failed.status).not.toBe(0);
  expect(failed.stderr).toContain("sandbox user already exists");
  const failedID = /^Operation: (\S+)$/m.exec(failed.stdout)?.[1];
  expect(failedID).toBeTruthy();
  const logs = await page.request.get(`${base}/api/sandboxes/${cliID}/logs`, {
    params: { host },
  });
  expect((await logs.json()).operations).toContainEqual(
    expect.objectContaining({
      id: failedID,
      status: "failed",
      host,
      reason: "sandbox user already exists",
      lines: expect.arrayContaining(["sandbox install failed"]),
    }),
  );
  await detail(page, cliID, "hosts");
  await showDetails(page);
  await expect(page.locator(`[data-operation-id="${failedID}"]`)).toContainText(
    "failed",
  );
  await expect(
    page.getByText(/sandbox user already exists/).first(),
  ).toBeVisible();
  await capture(
    page,
    "details",
    page.locator(`[data-operation-id="${failedID}"]`),
  );

  await page.goto(`${base}/sandboxes/`);
  const table = page.locator('[data-i7n-name="sandboxes.list.table"]');
  await expect(table.getByRole("row").filter({ hasText: cliID })).toContainText(
    "1 failed",
  );
  await capture(page, "list", table);
  await detail(page, httpID, "overview");
  await capture(
    page,
    "overview",
    page.locator('[data-i7n-name="sandboxes.detail.summary"]'),
  );
});

test(`Manage sandbox associations from the host page ${tags} @host-1151-sandboxes`, async ({page}) => {
  await signIn(page);
  // The catalogue contains a sandbox at capacity on a different inventory host.
  cli("sandbox","edit",httpID,"--max-install-count","1");
  try {
    await page.goto(`${base}/hosts/ssh-target/sandboxes/`);
    await page.getByRole("button",{name:"Install sandbox",exact:true}).click();
    const choices = page.getByRole("dialog");
    await expect(pickerChoices(choices).filter({hasText:guiID})).toBeVisible();
    await expect(pickerChoices(choices).filter({hasText:httpID})).toHaveCount(0);
    await choices.getByRole("button",{name:"Cancel"}).click();
  } finally {
    cli("sandbox","edit",httpID,"--max-install-count","2");
  }
  // Exercise the literal host address, not the retired host dialog. The
  // disposable CLI-created sandbox lets this page own install/sync/uninstall
  // without changing the later key-rotation fixture.
  await hostDetail(page);
  await expect(hostSandboxRow(page, httpID)).toBeVisible();
  await captureHost(page, "sandboxes", page.getByLabel("Host sandboxes"));
  await page.getByRole("button", { name: "Install sandbox", exact: true }).click();
  const hostPicker = page.getByRole("dialog");
  await expect(pickerChoices(hostPicker).filter({ hasText: "new" })).toHaveCount(1);
  await expect(pickerChoices(hostPicker).filter({hasText:httpID})).toHaveCount(0);
  await captureHost(page, "picker", hostPicker);
  await pickerChoices(hostPicker).filter({ hasText: "new" }).click();
  const hostInstall = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/api/sandboxes/new/install"),
  );
  await hostPicker.getByRole("button", { name: "Install", exact: true }).click();
  const hostInstallResponse = await hostInstall;
  expect(hostInstallResponse.status()).toBe(202);
  const hostInstallID = (await hostInstallResponse.json()).operation.id as string;
  const newRow = hostSandboxRow(page, "new");
  await expect(newRow).toContainText("installed", { timeout: 30_000 });
  await newRow.getByRole("button", { name: "View details of new", exact: true }).click();
  await expect(page.locator(`[data-operation-id="${hostInstallID}"]`)).toContainText("succeeded");
  await captureHost(page, "details", page.locator(`[data-operation-id="${hostInstallID}"]`));
  const hostSync = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/api/sandboxes/new/sync"),
  );
  await newRow.getByRole("button", { name: "Sync", exact: true }).click();
  const hostSyncResponse = await hostSync;
  expect(hostSyncResponse.status()).toBe(202);
  const hostSyncID = (await hostSyncResponse.json()).operation.id as string;
  await expect(page.locator(`[data-operation-id="${hostSyncID}"]`)).toContainText("succeeded", { timeout: 30_000 });
  await captureHost(page, "sync-log", page.locator(`[data-operation-id="${hostSyncID}"]`));
  expect(cli("sandbox", "logs", "new", "--host", host)).toContain(`${hostSyncID} succeeded`);
  await newRow.getByRole("button", { name: "Uninstall new", exact: true }).click();
  const uninstallDialog = page.getByRole("dialog", { name: `Uninstall new from ${host}?` });
  await captureHost(page, "uninstall", uninstallDialog);
  const hostUninstall = page.waitForResponse((response) =>
    response.request().method() === "POST" && response.url().endsWith("/api/sandboxes/new/uninstall"),
  );
  await uninstallDialog.getByRole("button", { name: "Uninstall", exact: true }).click();
  const hostUninstallResponse = await hostUninstall;
  expect(hostUninstallResponse.status()).toBe(202);
  const hostUninstallID = (await hostUninstallResponse.json()).operation.id as string;
  await expect(newRow).toHaveCount(0, { timeout: 30_000 });
  await hostDetail(page, "logs");
  const retained = page.locator(`[data-operation-id="${hostUninstallID}"]`);
  await expect(retained).toContainText("succeeded", { timeout: 30_000 });
  await retained.getByRole("button", { name: /^Log of Uninstall sandbox/ }).click();
  await expect(retained).toContainText("Operation output");
  await expect(steps(retained, "failed")).toHaveCount(0);
  expect(cli("sandbox", "logs", "new", "--host", host)).toContain(`${hostUninstallID} succeeded`);
  const projection = await page.request.get(`${base}/api/hosts/${host}`);
  expect(projection.ok()).toBe(true);
  const count=(await projection.json()).host.sandboxes.length;
  expect(count).toBe(3);
  await page.goto(`${base}/hosts/`);
  const inventory=page.locator('[data-i7n-name="hosts.table.list"]');
  const matched=inventory.getByRole("row").filter({has:page.getByRole("link",{name:host,exact:true})});
  await expect(matched.getByRole("cell").nth(3)).toHaveText(String(count));
  await captureHost(page,"list-populated",inventory);
});

test(`Edit sandbox settings, keep its address, and update defaults ${tags}`, async ({
  page,
}) => {
  await signIn(page);
  await detail(page, guiID, "overview");
  await page
    .getByRole("button", { name: "Edit description", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  await capture(page, "description", dialog);
  await dialog.getByLabel("Description", { exact: true }).fill("GUI edited");
  await dialog.getByLabel("Label 1 value").fill("gui-edit");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("main")).toContainText("GUI edited");
  await page.locator('[data-i7n-name="sandboxes.tab.settings"]').click();
  await capture(
    page,
    "settings",
    page.locator('[data-i7n-name="sandboxes.settings.actions"]'),
  );
  await page.getByRole("button", { name: "Edit name", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Edit name" });
  await capture(page, "rename", dialog);
  await dialog.getByLabel("Name", { exact: true }).fill("gui-browser-renamed");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(
    new RegExp("/sandboxes/" + guiID + "/settings/?$"),
  );
  await page.reload();
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("gui-browser-renamed");
  await page
    .getByRole("button", { name: "Edit max install count", exact: true })
    .click();
  dialog = page.getByRole("dialog", { name: "Edit max install count" });
  await capture(page, "count", dialog);
  await dialog.getByLabel(/Max install count/).fill("6");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toBeHidden();
  const edited = await record(page, guiID);
  expect(edited).toMatchObject({
    name: "gui-browser-renamed",
    identifier: guiID,
    user: "claw-gui-browser-sandbox",
    description: "GUI edited",
    labels: { origin: "gui-edit" },
    max_install_count: 6,
  });
  expect(cli("sandbox", "describe", guiID)).toContain(
    "Name: gui-browser-renamed",
  );
  await page.getByRole("button", { name: "Rotate keys", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Rotate the keys of gui-browser-renamed?" });
  await capture(page, "key-replace", dialog);
  await dialog
    .getByRole("button", { name: "Rotate keys", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  const rotated = await record(page, guiID);
  expect(rotated.key_fingerprint).not.toBe(edited.key_fingerprint);
  expect(rotated.key_generated_at).toBe(rotated.key_replaced_at);
  expect(rotated.hosts).toContainEqual(
    expect.objectContaining({ name: host, state: "configured" }),
  );
  await page
    .getByRole("button", { name: "Delete sandbox", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(host);
  await capture(page, "delete", dialog);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await detail(page, guiID, "hosts");
  await hostRow(page)
    .getByRole("button", { name: `Uninstall from ${host}`, exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(host);
  await capture(page, "uninstall", dialog);
  await dialog.getByRole("button", { name: "Cancel" }).click();

  await page.goto(`${base}/settings`);
  const editDefault = page.getByRole("button", { name: "Edit default max install count", exact: true });
  await editDefault.click();
  const defaults = page.getByRole("dialog", { name: "Edit default max install count" });
  const defaultCount = defaults.getByLabel("Default max install count", { exact: true });
  await expect(defaultCount).toHaveValue("3");
  await capture(page, "system-settings", defaultCount);
  await defaultCount.fill("0");
  expect(
    await defaultCount.evaluate(
      (input: HTMLInputElement) => input.validity.valid,
    ),
  ).toBe(false);
  expect(
    await defaultCount.evaluate(
      (input: HTMLInputElement) => input.validationMessage,
    ),
  ).not.toBe("");
  await defaultCount.fill("6");
  await defaults.getByRole("button", { name: "Save", exact: true }).click();
  await expect(defaults).toBeHidden();
  await expect(
    page.getByText("Default max install count saved.", { exact: true }),
  ).toBeVisible();
  await page.goto(`${base}/sandboxes/new/`);
  await expect(
    page.getByLabel("Max install count", { exact: true }),
  ).toHaveAttribute("placeholder", /6/);
  await page.getByLabel("Name", { exact: true }).fill("gui-default-sandbox");
  await page
    .getByRole("button", { name: "Create sandbox and continue", exact: true })
    .click();
  await expect(page).toHaveURL(/step=agent&sandbox=gui-default-sandbox$/);
  expect((await record(page, "gui-default-sandbox")).max_install_count).toBe(6);
  expect((await record(page, httpID)).max_install_count).toBe(2);
  await page.goto(`${base}/sandboxes/new/`);
  await page.getByLabel("Name", { exact: true }).fill(httpID);
  await page
    .getByRole("button", { name: "Create sandbox and continue", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: /already|taken/i }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/sandboxes\/new\/?$/);
});

test("a signed-in browser syncs the rotated key and recovers lost access @sandbox-1148 @sandbox-1150", async ({
  page,
}) => {
  const evidenceDirectory = process.env.CLAWRIUM_SANDBOX_EVIDENCE_DIR;
  if (evidenceDirectory) mkdirSync(evidenceDirectory, { recursive: true });
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(
    !password || !clawctl || !config || !project,
    "requires the owned sandbox browser fixture",
  );
  const host = "sandbox-browser-host";
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/, { timeout: 15_000 });
  const handoff = await page.request.get(
    `${base}/api/sandboxes/gui-browser-sandbox`,
  );
  expect(handoff.ok()).toBe(true);
  const { sandbox: rotated } = await handoff.json();
  expect(rotated.hosts).toContainEqual(
    expect.objectContaining({ name: host, state: "configured" }),
  );
  await detail(page, rotated.identifier, "hosts");
  const path = `/api/sandboxes/${encodeURIComponent(rotated.identifier)}`;
  const state = hostRow(page);
  const row = (id: string) => page.locator(`[data-operation-id="${id}"]`);
  const fixture = (...args: string[]) =>
    execFileSync(
      "docker",
      [
        ...composeArgs(project!),
        "exec",
        "-T",
        "--user",
        rotated.user,
        "ssh-target",
        ...args,
      ],
      { encoding: "utf8" },
    );
  const logs = () =>
    execFileSync(
      clawctl!,
      ["sandbox", "logs", rotated.identifier, "--host", host],
      { env, encoding: "utf8" },
    );
  const operation = async (id: string) => {
    const response = await page.request.get(`${base}${path}/logs`, {
      params: { host },
    });
    expect(response.ok()).toBe(true);
    const body = (await response.json()) as {
      operations: {
        id: string;
        status: string;
        lines: string[];
        reason?: string;
      }[];
    };
    return body.operations.find((item) => item.id === id);
  };
  const keyPath = `/home/${rotated.user}/.ssh/authorized_keys`;
  const beforeRotate = fixture("ssh-keygen", "-lf", keyPath).split(/\s+/)[1];
  expect(beforeRotate).toMatch(/^SHA256:/);
  expect(beforeRotate).not.toBe(rotated.key_fingerprint);
  const userFile = `/home/${rotated.user}/sync-acceptance.txt`;
  fixture(
    "sh",
    "-ceu",
    'printf "%s" "existing sandbox data" > "$1"',
    "sh",
    userFile,
  );
  await expect(state).toContainText("configured");
  // Pause the owned SSH fixture immediately after the managed key is written.
  // The browser can then observe this operation's running log at either viewport.
  const targetShell = (script: string) =>
    execFileSync(
      "docker",
      [...composeArgs(project!), "exec", "-T", "ssh-target", "sh", "-se"],
      { input: script, encoding: "utf8" },
    );
  targetShell(`test ! -e /usr/local/bin/mv
cat >/usr/local/bin/mv <<'WRAPPER'
#!/bin/sh
/bin/mv "$@" || exit 1
case "$*" in
  *.ssh/authorized_keys)
    for attempt in $(seq 1 200); do
      test ! -e /tmp/gui-sync-release || exit 0
      sleep .1
    done
    exit 1 ;;
esac
WRAPPER
chmod 755 /usr/local/bin/mv`);
  let guiID: string;
  try {
    const started = page.waitForResponse(
      (r) =>
        r.url().endsWith(`${path}/sync`) && r.request().method() === "POST",
    );
    await state.getByRole("button", { name: `Sync on ${host}`, exact: true }).click();
    const accepted = await started;
    expect(accepted.status()).toBe(202);
    guiID = (await accepted.json()).operation.id;
    await expect(steps(row(guiID), "running")).not.toHaveCount(0);
    await capture(page, "sync-log", row(guiID));
  } finally {
    targetShell("touch /tmp/gui-sync-release\nrm -f /usr/local/bin/mv");
  }
  await expect(state).toContainText("installed");
  await expect(steps(row(guiID), "running")).toHaveCount(0);
  await expect(steps(row(guiID), "failed")).toHaveCount(0);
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
  const reapplied = await page.request.post(`${base}${path}/sync`, {
    data: { host },
  });
  expect(reapplied.status()).toBe(202);
  const httpID = (await reapplied.json()).operation.id;
  await showDetails(page);
  await expect(row(httpID)).toContainText("installed");
  expect(logs()).toContain(`${httpID} succeeded`);
  expect(fixture("stat", "-c", "%i %y", keyPath)).toBe(beforeSync);

  // The disposable sandbox loses its public authorization. Sync must report
  // the failure, then normal Install must restore access and preserve its data.
  fixture("mv", keyPath, `${keyPath}.fixture-backup`);
  const replacement = await page.request.put(`${base}${path}`, {
    data: { replace_keys: true },
  });
  expect(replacement.ok()).toBe(true);
  const recoveryFingerprint = (await replacement.json()).sandbox
    .key_fingerprint;
  expect(recoveryFingerprint).not.toBe(rotated.key_fingerprint);
  await expect(state).toContainText("configured");
  const rejected = spawnSync(
    clawctl!,
    ["sandbox", "sync", rotated.identifier, "--host", host],
    { env, encoding: "utf8", timeout: 30_000 },
  );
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
  await expect(steps(row(cliID!), "failed")).not.toHaveCount(0);
  await expect(state).toContainText("failed");
  const other = await page.request.get(
    `${base}/api/sandboxes/http-browser-sandbox`,
  );
  expect(other.ok()).toBe(true);
  expect((await other.json()).sandbox.hosts).toContainEqual(
    expect.objectContaining({ name: host, state: "installed" }),
  );
  if (evidenceDirectory) {
    await row(cliID!).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(evidenceDirectory, "1148-sync-failure-narrow.png"),
    });
  }
  const recovering = page.waitForResponse(
    (r) =>
      r.url().endsWith(`${path}/install`) && r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: `Reinstall on ${host}`, exact: true })
    .click();
  const recovered = await recovering;
  expect(recovered.status()).toBe(202);
  const recoveryID = (await recovered.json()).operation.id;
  await expect(row(recoveryID)).toContainText("installed", { timeout: 30_000 });
  await expect(steps(row(recoveryID), "failed")).toHaveCount(0);
  expect(fixture("cat", userFile)).toBe("existing sandbox data");
  expect(fixture("ssh-keygen", "-lf", keyPath)).toContain(recoveryFingerprint);
  if (evidenceDirectory) {
    await page.setViewportSize({ width: 1440, height: 960 });
    await row(recoveryID).scrollIntoViewIfNeeded();
    await page.screenshot({
      path: join(evidenceDirectory, "1148-sync-recovery-desktop.png"),
    });
  }
});
