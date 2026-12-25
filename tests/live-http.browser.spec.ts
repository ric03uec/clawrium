import { expect, test } from "@playwright/test";
import { composeArgs, openHostDetail } from "./browser-fixture";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expectOperationAcrossClients, interruptAndRetryAtSelectedStep } from "./host-operation-tracking";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
async function openAddHost(page: import("@playwright/test").Page) {
  if (new URL(page.url()).pathname === "/sign-in") await expect(page).toHaveURL(/\/sandboxes\/?$/);
  if (!/^\/hosts\/?$/.test(new URL(page.url()).pathname)) {
    await page.goto(new URL("/hosts/", page.url()).href);
  }
  const dialog = page.getByRole("dialog", { name: "Add host" });
  if (!(await dialog.isVisible().catch(() => false)))
    await page.getByRole("button", { name: "Add host", exact: true }).first().click();
  await expect(dialog).toBeVisible();
  return dialog;
}

// The list can paint a newly-created host before the detail poll has received
// its complete record. Wait for that named record, then assert the literal
// address in the painted dialog; do not use an arbitrary UI delay.
async function expectConnectivityAddress(page: import("@playwright/test").Page, name: string, address: string) {
  await expect.poll(async () => page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" });
    return response.ok ? (await response.json()).host.address : "";
  }, name), { timeout: 15_000 }).toBe(address);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText(name);
  await expect(page.locator('[data-i7n-name="hosts.card.details"]').getByText(address, { exact: true })).toBeVisible({ timeout: 15_000 });
}

// Evidence is deliberately opt-in and is only called by the isolated live
// fixture tests below. Keeping it here gives reviewers the actual operator
// surface at both approved viewports without changing normal test artifacts.
async function captureHostEvidence(page: import("@playwright/test").Page, name: string) {
  const directory = process.env.CLAWRIUM_HOST_EVIDENCE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const original = page.viewportSize();
  if (name === "list") {
    await expect(page).toHaveURL(url => /^\/hosts\/?$/.test(url.pathname));
    await expect(page.locator('[data-i7n-name="hosts.table.list"]').getByRole("link").first()).toBeVisible();
  }
  for (const [suffix, width, height] of [["desktop", 1440, 960], ["narrow", 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    await page.screenshot({ path: join(directory, `${name}-${suffix}.png`), animations:"disabled" });
  }
  if (original) await page.setViewportSize(original);
}

async function expectHostTab(
  page: import("@playwright/test").Page,
  tab: "overview" | "sandboxes" | "logs" | "settings",
  operationID?: string,
) {
  await expect(page).toHaveURL((url) =>
    /^\/hosts\/[^/]+\/(overview|sandboxes|logs|settings)\/$/.test(url.pathname) &&
    url.pathname.endsWith(`/${tab}/`) &&
    (operationID === undefined || url.searchParams.get("operation") === operationID),
  );
}

async function expectFocusedOperationLog(
  page: import("@playwright/test").Page,
  id: string,
) {
  await expect(page.locator(`[data-operation-id="${id}"]`).getByRole("button", { name: /^Log of / })).toHaveAttribute("aria-expanded", "true", { timeout: 15_000 });
}

// Fills the Add host dialog. The host is saved as soon as it is submitted, and
// the dialog then shows the setup script for it.
async function submitAddHost(page: import("@playwright/test").Page, name: string, address: string, description = "") {
  const dialog = page.getByRole("dialog", { name: "Add host" });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Address", { exact: true }).fill(address);
  await dialog.getByLabel("Clawrium account").fill("clawrium");
  if (description) await dialog.getByLabel("Description (optional)").fill(description);
  const posted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/setup"));
  await dialog.getByRole("button", { name: "Add host", exact: true }).click();
  const response = await posted;
  expect(response.status(), await response.text()).toBe(201);
  const body = await response.json() as { enrollment_id: string; setup: string };
  await expect(dialog.getByTestId("host-setup-block")).toBeVisible();
  return body;
}

// Leaves the dialog and opens the saved host's page through its list row.
async function openPendingHost(page: import("@playwright/test").Page, name: string) {
  await page.getByRole("dialog", { name: "Add host" }).getByRole("button", { name: "Done" }).click();
  await page.locator('[data-i7n-name="hosts.table.list"]').getByRole("link", { name, exact: true }).click();
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText(name);
}

// Starts initialization again on a ready host from its Settings tab, and
// returns the operation's ID.
async function reinitialize(page: import("@playwright/test").Page, host: string) {
  await page.locator('[data-i7n-name="hosts.button.reinitialize"]').click();
  const posted = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/hosts/${host}/reinitialize`) && response.status() === 202);
  await page.getByRole("dialog", { name: `Reinitialize ${host}?`, exact: true }).getByRole("button", { name: "Reinitialize", exact: true }).click();
  return (await (await posted).json() as { id: string }).id;
}

// Operation logs open in place under their row.
async function openOperationLog(page: import("@playwright/test").Page, id: string) {
  const row = page.locator(`[data-operation-id="${id}"]`);
  const toggle = row.getByRole("button", { name: /^Log of / });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  return row;
}

async function expectValidationFailure(page: import("@playwright/test").Page, reason: string) {
  await page.getByRole("button", { name: "Validate host", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Validation failed." })).toBeVisible();
  const toggle = page.getByRole("region", { name: "Operations" }).getByRole("button", { name: /^Log of Validate host/ }).first();
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await expect(page.getByRole("region", { name: "Operations" })).toContainText(reason);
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

test("a signed-in browser @catalogue-1144 renders the action list and searchable picker", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires the isolated authenticated browser fixture");
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/);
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
  await expect(page).toHaveURL(/\/sandboxes$/);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const setup = await page.evaluate(async (host) => await (await fetch("/api/hosts/setup", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: host, address: "ssh-target:2222", user: "clawrium", labels: { origin: "browser-status" } }) })).json(), name);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "bash", "-s"], { input: setup.setup, encoding: "utf8" });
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
  const machine = page.locator('[data-i7n-name="hosts.card.details"]');
  await expect(machine.locator(".ds-kv-item").filter({ has: page.locator("dt", { hasText: /^Last status check$/ }) }).locator("dd")).not.toHaveText("Never");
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
  await openHostDetail(page, name, "settings");
  await page.waitForTimeout(1_100);
  await page.locator('[data-i7n-name="hosts.button.check"]').click();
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
    await page.locator('[data-i7n-name="hosts.button.check"]').click();
    const missingResponse = await guiMissingCheck;
    expect(missingResponse.status()).toBe(200);
    expect((await missingResponse.json()).host.observation.managed_state).not.toBe("present");
    await expect(page.getByRole("status")).toContainText(missingReason);
    execFileSync(clawctl!, ["host", "initialize", name], { env, encoding: "utf8" });
    await expect.poll(async () => page.evaluate(async (host) => (await (await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" })).json()).host.actual_state, name), { timeout: 20_000 }).toBe("ready");
    execFileSync("docker", [...compose, "stop", "ssh-target"], { stdio: "ignore" });
    await page.locator('[data-i7n-name="hosts.button.check"]').click();
    await expect(page.getByRole("status")).toContainText("host unreachable");
    await page.locator('[data-i7n-name="hosts.tab.overview"]').click();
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

test("a signed-in browser removes sandboxes and deletes reachable and unreachable hosts @host-delete @sandbox-1149", async ({ page }) => {
  test.setTimeout(180_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !clawctl || !config || !project, "requires the isolated host-operation fixture and built clawctl");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  const compose = composeArgs(project!);
  const enrollInGUI = async (host: string, service: string) => {
    await openAddHost(page);
    const setupBody = await submitAddHost(page, host, `${service}:2222`);
    execFileSync("docker", [...compose, "exec", "-T", service, "bash", "-s"], { input: setupBody.setup, encoding: "utf8" });
    await openPendingHost(page, host);
    await page.getByRole("button", { name: "Validate host", exact: true }).click();
    const initialized = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/api/hosts/${host}/initialize`) && response.status() === 202);
    await page.getByRole("button", { name: "Initialize host", exact: true }).click();
    const initializedBody = await (await initialized).json() as { operation?: { id?: string }; id?: string };
    await expectHostTab(page, "overview", initializedBody.operation?.id || initializedBody.id);
    await expect.poll(async () => {
      const response = await page.request.get(`${base}/api/hosts/${encodeURIComponent(host)}`);
      return response.ok() ? (await response.json()).host.actual_state : "missing";
    }, { timeout: 30_000 }).toBe("ready");
    await openHostDetail(page, host);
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
    await page.goto(`${base}/hosts/`);
    const inventory = page.locator('[data-i7n-name="hosts.table.list"]');
    await expect(inventory).toBeVisible();
    await expect(inventory.getByRole("link", {name:host, exact:true})).toHaveCount(0);
    await page.goto(`${base}/hosts/${encodeURIComponent(host)}/logs/`);
    await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Not found");
    await expect(page.locator('[data-i7n-name="host.not-found.callout"]')).toContainText("Host not found.");
    await expect(page.locator("[data-operation-id]")).toHaveCount(0);
  };

  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });

  const normal = "browser-1124-normal";
  const normalSetup = await enrollInGUI(normal, "ssh-target");
  const removable = "browser-remove-one";
  const peer = "browser-remove-peer";
  const cli = (...args: string[]) => execFileSync(clawctl!, args, { env, encoding: "utf8" });
  const sandboxRecord = async (id: string) => {
    const response = await page.request.get(`${base}/api/sandboxes/${id}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).sandbox;
  };
  // The sandbox UI is identifier-addressed. Enter through the painted list,
  // then use the literal tab that an operator would use rather than turning a
  // direct API read into a substitute for the new detail surface.
  const openSandboxTab = async (name: string, identifier: string, tab: "Hosts" | "Settings") => {
    await page.goto(`${base}/sandboxes`);
    const link = page.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/sandboxes/${encodeURIComponent(identifier)}/`));
    await page.locator('[data-i7n-name="sandboxes.tab-nav.sections"]').getByRole("link", { name: new RegExp(`^${tab}`) }).click();
    await expect(page).toHaveURL(new RegExp(`/sandboxes/${encodeURIComponent(identifier)}/${tab.toLowerCase()}/`));
  };
  const sandboxHostRow = (host: string) => page.locator('[data-i7n-name="sandboxes.hosts.table"] tbody tr').filter({ hasText: host });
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
  for (const sandbox of [removable, peer]) {
    cli("sandbox", "create", sandbox, "--max-install-count", "1");
    expect(cli("sandbox", "install", sandbox, "--host", normal)).toContain("sandbox install succeeded");
  }
  const removableSandbox = await sandboxRecord(removable);
  const peerSandbox = await sandboxRecord(peer);
  const removableID = removableSandbox.identifier;
  const peerID = peerSandbox.identifier;
  const removableUser = removableSandbox.user;
  const peerUser = peerSandbox.user;
  await openSandboxTab(removable, removableID, "Hosts");
  await sandboxHostRow(normal).getByRole("button", { name: `Uninstall from ${normal}`, exact: true }).click();
  const uninstallDialog = page.getByRole("dialog", { name: `Uninstall ${removable} from ${normal}?` });
  await expect(uninstallDialog).toContainText(removableUser);
  await uninstallDialog.getByRole("button", { name: "Cancel" }).click();
  expect(accountExists("ssh-target", removableUser)).toBe(true);
  await sandboxHostRow(normal).getByRole("button", { name: `Uninstall from ${normal}`, exact: true }).click();
  const uninstall = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith(`/api/sandboxes/${removableID}/uninstall`));
  await uninstallDialog.getByRole("button", { name: "Uninstall", exact: true }).click();
  const accepted = await uninstall;
  expect(accepted.status()).toBe(202);
  const uninstallID = (await accepted.json()).operation.id;
  await expect(page.getByRole("status")).toContainText("Uninstall started.");
  await expect.poll(async () => (await sandboxRecord(removableID)).hosts, { timeout: 30_000 }).toEqual([]);
  expect(cli("sandbox", "logs", removableID, "--host", normal)).toContain(`${uninstallID} succeeded`);
  expect(accountExists("ssh-target", removableUser)).toBe(false);
  expect(accountExists("ssh-target", peerUser)).toBe(true);
  expect((await sandboxRecord(peerID)).hosts).toContainEqual(expect.objectContaining({ name: normal, state: "installed" }));

  await expect(page.locator('[data-i7n-name="sandboxes.hosts.table"]')).toContainText("Not installed on any host yet.");
  await openSandboxTab(removable, removableID, "Settings");
  await page.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  const deleteSandbox = page.getByRole("dialog", { name: `Delete ${removable}?` });
  await expect(deleteSandbox).toContainText("no hosts");
  // A separate client adds the association after this dialog was opened.
  // Keep the already-painted confirmation inventory while it does so. Once
  // released, the real DELETE must reject that stale snapshot and the dialog
  // must repaint the live host list before a retry is allowed.
  const inventoryPath = `**/api/sandboxes/${removableID}`;
  const holdInventory = (route: import("@playwright/test").Route) =>
    route.request().method() === "GET" ? route.abort() : route.continue();
  await page.route(inventoryPath, holdInventory);
  expect(cli("sandbox", "install", removableID, "--host", normal)).toContain("sandbox install succeeded");
  await page.unroute(inventoryPath, holdInventory);
  const stale = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${removableID}`));
  await deleteSandbox.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  expect((await stale).status()).toBe(409);
  await expect(deleteSandbox.getByRole("alert")).toBeVisible();
  await expect(deleteSandbox).toContainText(normal);
  expect(accountExists("ssh-target", removableUser)).toBe(true);
  await capture("1149-sandbox-delete-confirmation.png");
  const deletedSandbox = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${removableID}`));
  await deleteSandbox.getByRole("button", { name: "Delete sandbox", exact: true }).click();
  expect((await deletedSandbox).status()).toBe(200);
  await expect(page.getByRole("link", { name: removable, exact: true })).toHaveCount(0);
  expect((await page.request.get(`${base}/api/sandboxes/${removableID}`)).status()).toBe(404);
  expect(spawnSync(clawctl!, ["sandbox", "describe", removableID], { env }).status).not.toBe(0);
  expect(accountExists("ssh-target", removableUser)).toBe(false);
  await openHostDetail(page, normal, "sandboxes");
  await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
  await openHostDetail(page, normal, "settings");
  await captureHostEvidence(page, "settings");
  await page.locator('[data-i7n-name="hosts.button.delete-open"]').click();
  const normalDeleteDialog = page.getByRole("dialog", { name: `Delete ${normal}?`, exact: true });
  await expect(normalDeleteDialog).toBeVisible();
  await expect(normalDeleteDialog.getByRole("region", { name: "Affected sandboxes" })).toContainText(peer);
  await captureHostEvidence(page, "delete");
  await page.screenshot({ path: test.info().outputPath("1125-hosts-delete.png"), fullPage: false });
  // A GUI cancellation is local only: mismatched confirmation cannot enable a
  // DELETE and the durable host remains visible to both clients.
  await page.getByLabel(`Type ${normal} to confirm deletion`).fill("wrong-name");
  await expect(page.getByRole("button", { name: "Delete host", exact: true })).toBeDisabled();
  expect(JSON.parse(execFileSync(clawctl!, ["host", "describe", normal, "--json"], { env, encoding: "utf8" })).host.name).toBe(normal);
  snapshotManagedKey(normalSetup.enrollment_id, "browser-1124-retired-key");
  expect(managedKeySSH("browser-1124-retired-key", "ssh-target").status).toBe(0);
  await page.keyboard.press("Escape");
  await expect(normalDeleteDialog).toBeHidden();
  await page.locator('[data-i7n-name="hosts.button.delete-open"]').click();
  await normalDeleteDialog.getByLabel(`Type ${normal} to confirm deletion`).fill(normal);
  const normalDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/hosts/${normal}`));
  await normalDeleteDialog.getByRole("button", { name: "Delete host", exact: true }).click();
  const normalResponse = await normalDelete;
  expect(normalResponse.status()).toBe(200);
  expect(await normalResponse.json()).toMatchObject({ deleted: true, name: normal });
  await expect(page.getByRole("status")).toHaveText(`${normal} was deleted.`);
  await expectRemovedEverywhere(normal);
  expect((await sandboxRecord(peerID)).hosts).toEqual([]);
  expect(cli("sandbox", "describe", peerID)).toContain("Hosts: none");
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
  await expectRemovedEverywhere(normal);

  const cliDeleted = "browser-1124-cli";
  await enrollInGUI(cliDeleted, "ssh-target");
  expect(execFileSync(clawctl!, ["host", "delete", cliDeleted, "--confirm-name", cliDeleted], { env, encoding: "utf8" })).toContain(`Deleted host: ${cliDeleted}`);
  await expectRemovedEverywhere(cliDeleted);

  const forced = "browser-1124-forced";
  const forcedSetup = await enrollInGUI(forced, "ssh-target-2");
  expect(cli("sandbox", "install", peerID, "--host", forced)).toContain("sandbox install succeeded");
  await openHostDetail(page, forced, "sandboxes");
  await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
  snapshotManagedKey(forcedSetup.enrollment_id, "browser-1124-forced-key");
  execFileSync("docker", [...compose, "stop", "ssh-target-2"], { stdio: "ignore" });
  try {
    await openSandboxTab(peer, peerID, "Settings");
    await page.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const blockedDelete = page.getByRole("dialog", { name: `Delete ${peer}?` });
    await expect(blockedDelete).toContainText(forced);
    await blockedDelete.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    await expect(blockedDelete.getByRole("alert")).toContainText(forced, { timeout: 25_000 });
    expect((await sandboxRecord(peerID)).hosts).toContainEqual(expect.objectContaining({ name: forced, state: "failed" }));
    await page.setViewportSize({ width: 390, height: 844 });
    await capture("1149-sandbox-delete-failed-narrow.png");
    await blockedDelete.getByRole("button", { name: "Cancel" }).click();
    await openSandboxTab(peer, peerID, "Hosts");
    await expect(page.locator('[data-i7n-name="sandboxes.hosts.table"]')).toContainText("failed");
    await openHostDetail(page, forced, "sandboxes");
    await expect(page.getByLabel("Host sandboxes")).toContainText(peer);
    await openHostDetail(page, forced, "settings");
    await page.locator('[data-i7n-name="hosts.button.delete-open"]').click();
    const forcedDeleteDialog = page.getByRole("dialog", { name: `Delete ${forced}?`, exact: true });
    await expect(forcedDeleteDialog.getByRole("region", { name: "Affected sandboxes" })).toContainText(peer);
    await page.getByLabel(`Type ${forced} to confirm deletion`).fill(forced);
    const failedDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/hosts/${forced}`));
    await forcedDeleteDialog.getByRole("button", { name: "Delete host", exact: true }).click();
    expect((await failedDelete).status()).not.toBe(200);
    const failedDeleteDialog = page.getByRole("dialog", { name: "Host deletion failed", exact: true });
    await expect(failedDeleteDialog).toContainText("unreachable");
    await captureHostEvidence(page, "force-delete");
    const forceDelete = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().includes(`/api/hosts/${forced}?force=true`));
    await page.getByRole("button", { name: "Force delete host", exact: true }).click();
    const forcedResponse = await forceDelete;
    expect(forcedResponse.status()).toBe(200);
    const forcedBody = await forcedResponse.json();
    expect(forcedBody).toMatchObject({ deleted: true, name: forced, cleanupCommand: expect.any(String) });
    expect((await sandboxRecord(peerID)).hosts).toEqual([]);
    expect(forcedBody.cleanupCommand).toContain(peerUser);
    await expect(page.locator('[data-i7n-name="hosts.terminal.cleanup"]')).toContainText(forcedBody.cleanupCommand);
    await captureHostEvidence(page, "cleanup");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await page.getByRole("button", { name: "Copy cleanup command" }).click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied === forcedBody.cleanupCommand).toBe(true);
    await expectRemovedEverywhere(forced);
    execFileSync("docker", [...compose, "up", "-d", "--wait", "ssh-target-2"], { stdio: "ignore" });
    expect(managedKeySSH("browser-1124-forced-key", "ssh-target-2").status).toBe(0);
    expect(accountExists("ssh-target-2", peerUser)).toBe(true);
    execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "bash", "-s"], { input: copied, encoding: "utf8" });
    execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "test", "!", "-e", "/home/clawrium/.config/clawrium/host-state.json"]);
    expect(accountExists("ssh-target-2", peerUser)).toBe(false);
    const forcedRevoked = managedKeySSH("browser-1124-forced-key", "ssh-target-2");
    expect(forcedRevoked.status).not.toBe(0);
    expect(forcedRevoked.output.join("")).toContain("Permission denied");
    await openSandboxTab(peer, peerID, "Settings");
    await page.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const emptyDelete = page.getByRole("dialog", { name: `Delete ${peer}?` });
    await expect(emptyDelete).toContainText("no hosts");
    const emptyRemoval = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().endsWith(`/api/sandboxes/${peerID}`));
    await emptyDelete.getByRole("button", { name: "Delete sandbox", exact: true }).click();
    const removed = await emptyRemoval;
    expect(removed.status()).toBe(200);
    await expect(emptyDelete).toBeHidden();
    await expect(page.getByRole("link", { name: peer, exact: true })).toHaveCount(0);
    expect((await page.request.get(`${base}/api/sandboxes/${peerID}`)).status()).toBe(404);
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
    await expect(page).toHaveURL(/\/sandboxes$/);
    await page.goto(`${base}/hosts/`);
    await expect(page.getByRole("button", { name: "Add host", exact: true })).toBeVisible();
    await expect(page.getByText("No hosts yet. Add a host to install sandboxes on it.", { exact: true })).toBeVisible();
  } else {
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
    );
  }
  for (const route of ["/hosts", "/agents", "/providers", "/integrations", "/settings", "/catalogue"]) {
    await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-nav-style="plain"]')).toBeVisible();
    await expect(page.locator('img[src="/clawrium-logo.png"]')).toBeVisible();
    await expect(page.getByText("Agent fleet manager").first()).toBeVisible();
    await expect(page.getByRole("navigation").getByText("Configuration")).toBeVisible();
    // The top bar and the footer link to it as well.
    await expect(page.getByRole("link", { name: "GitHub" }).first()).toHaveAttribute(
      "href",
      "https://github.com/ric03uec/clawrium",
    );
  }
  await page.goto(`${base}/hosts`);
  await page.screenshot({ path: test.info().outputPath("1119-shell-expanded.png"), fullPage: true });
  await page.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(page.locator('[data-nav="collapsed"]')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1119-shell-collapsed.png"), fullPage: true });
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
  let restarting = false;
  let restarts = 0;
  // Capture authenticated host JSON before it reaches page lifecycle. Reading
  // a Response after a later navigation can lose the underlying resource.
  await page.route("**/api/hosts/**", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    // The selected-step interruption intentionally tears down the connection.
    // Let the browser retry that transient read; only completed responses are
    // captured for the raw-fixture-leak assertion. A failure is expected only
    // when a kernel restart overlapped this request.
    const startedDuringRestart = restarting;
    const restartsBefore = restarts;
    try {
      const upstream = await route.fetch();
      const body = await upstream.body();
      operationBodies.push(body.toString("utf8"));
      await route.fulfill({ response: upstream, body });
    } catch (cause) {
      if (!startedDuringRestart && restarts === restartsBefore)
        throw new Error(`unexpected host-history route failure: ${route.request().url()}: ${cause}`);
      await route.continue();
    }
  });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openHostDetail(page, "ssh-target", "logs");
  const cli = (args: string[], input?: string) => execFileSync(clawctl!, args, { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, input, encoding: "utf8" });
  const clients = [{ name: "clawctl", logs: (host: string) => cli(["host", "logs", host]) }];
  const tracked = (id: string, type: string) => ({ host: "ssh-target", id, type, startedLine: `workflow ${type} started`, succeededLine: `workflow ${type} succeeded` });
  const assertRecord = (id: string, status: string, type = "initialize") => expectOperationAcrossClients(page, clients, tracked(id, type), status);
  cli(["server", "set", base!]); cli(["sign-in", "--password-stdin"], password!);
  const fixture = (args: string[]) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
  fixture(["hold-operation", "ssh-target"]);
  try {
  const apiID = await page.evaluate(async () => (await (await fetch("/api/hosts/ssh-target/operations", { method: "POST", credentials: "same-origin" })).json()).id);
  const apiRow = page.locator(`[data-operation-id="${apiID}"]`);
  await expect(apiRow).toContainText(/Initialize host.*running/);
  await assertRecord(apiID, "running");
  const secondContext = await browser.newContext();
  try {
    const secondPage = await secondContext.newPage();
    await secondPage.goto(`${base}/sign-in`);
    await secondPage.getByLabel("Password").fill(password!);
    await secondPage.getByRole("button", { name: "Sign in" }).click();
    await expect(secondPage).toHaveURL(/\/sandboxes$/);
    await secondPage.goto(`${base}/hosts/`);
    const health = await secondPage.evaluate(async () => (await (await fetch("/healthz")).json()).status);
    expect(health).toBe("healthy");
    await expect(secondPage.locator('[data-i7n-name="hosts.table.list"]')).toContainText("ssh-target");
    await expect(secondPage.locator('[data-i7n-name="hosts.table.list"]')).toContainText("ssh-target-2");
    await openHostDetail(secondPage, "ssh-target", "logs");
    await expect(secondPage.locator(`[data-operation-id="${apiID}"]`)).toContainText(/Initialize host.*running/);
  } finally {
    await secondContext.close();
  }
  await openOperationLog(page, apiID);
  // Interrupt at the fixture's named hold point, then retry from the painted
  // browser. The shared ID assertion observes HTTP, clawctl, and the UI both
  // before and after the recovery instead of relying on operation order.
  const compose = composeArgs(project!);
  const restartKernel = () => {
    restarting = true;
    restarts += 1;
    execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" });
    execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  };
  const waitForKernel = async () => {
    await expect.poll(async () => page.evaluate(async () => {
      try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; }
    }), { timeout: 15_000 }).toBe("healthy");
    restarting = false;
  };
  const retryFromBrowser = async () => {
    await openHostDetail(page, "ssh-target", "settings");
    const response = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/hosts/ssh-target/operations") && r.status() === 202);
    await page.locator('[data-i7n-name="hosts.button.retry"]').click();
    const retryID = ((await response).json() as Promise<{ id: string }>).then((body) => body.id);
    await expectHostTab(page, "logs", await retryID);
    await expectFocusedOperationLog(page, await retryID);
    await expect(page.locator(`[data-operation-id="${await retryID}"]`)).toContainText(/Initialize host.*succeeded/, { timeout: 15_000 });
    await assertRecord(await retryID, "succeeded");
  };
  await interruptAndRetryAtSelectedStep({
    interrupt: restartKernel,
    waitForReady: waitForKernel,
    reopen: async () => { await openHostDetail(page, "ssh-target", "logs"); },
    assertInterrupted: async () => { await expect(apiRow).toContainText(/Initialize host.*interrupted/, { timeout: 15_000 }); await assertRecord(apiID, "interrupted"); },
    release: () => fixture(["release-operation", "ssh-target"]),
    retry: retryFromBrowser,
  });
  await page.goto(`${base}/settings`);
  await openHostDetail(page, "ssh-target", "logs");
  await expect(page.locator(`[data-operation-id="${apiID}"]`)).toBeVisible();
  await expect(apiRow).toContainText(/Initialize host.*interrupted/);
  await assertRecord(apiID, "interrupted");
  const beforeCLI = await page.locator("[data-operation-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-operation-id")));
  const child = spawn(clawctl!, ["host", "initialize", "ssh-target"], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! } });
  const childDone = new Promise<void>((resolve, reject) => child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`clawctl exited ${code}`))));
  await expect(page.locator("[data-operation-id]")).toHaveCount(beforeCLI.length + 1, { timeout: 15000 });
  const cliID = await page.locator("[data-operation-id]").evaluateAll((rows, known) => rows.map((row) => row.getAttribute("data-operation-id")).find((id) => !known.includes(id))!, beforeCLI);
  const cliRow = page.locator(`[data-operation-id="${cliID}"]`);
  await expect(cliRow).toContainText(/Initialize host.*running/);
  await assertRecord(cliID, "running");
  await childDone;
  await expect(cliRow).toContainText(/Initialize host.*succeeded/);
  await assertRecord(cliID, "succeeded");
  await openOperationLog(page, cliID);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("ssh-target");
  await openHostDetail(page, "ssh-target", "settings");
  const uiID = await reinitialize(page, "ssh-target");
  await expectHostTab(page, "logs", uiID);
  await expectFocusedOperationLog(page, uiID);
  await expect(page.locator(`[data-operation-id="${uiID}"]`)).toBeVisible({ timeout: 15_000 });
  const uiRow = page.locator(`[data-operation-id="${uiID}"]`);
  await expect(uiRow).toContainText(/Reinitialize.*running/);
  await assertRecord(uiID, "running", "reinitialize");
  await expect(uiRow).toContainText(/Reinitialize.*succeeded/, { timeout: 15000 });
  await assertRecord(uiID, "succeeded", "reinitialize");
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
  // Let running route handlers finish before the page closes under them.
  await page.unrouteAll({ behavior: "wait" });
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
    await expect(view).toHaveURL(/\/sandboxes$/);
    await view.goto(`${base}/hosts/`);
    await expect(view.locator('[data-i7n-name="hosts.table.list"]')).toBeVisible();
    await openHostDetail(view, host, "settings");
  };
  const startPainted = async (view: typeof page, host: string) => {
    await expect(view.locator(".ds-app-topbar-subtitle")).toHaveText(host);
    await view.locator('[data-i7n-name="hosts.tab.settings"]').click();
    const id = await reinitialize(view, host);
    await expectHostTab(view, "logs", id);
    await expectFocusedOperationLog(view, id);
    await expect(view.locator(`[data-operation-id="${id}"]`)).toBeVisible({ timeout: 15_000 });
    return id;
  };
  await signIn(page, "ssh-target"); await signIn(second, "ssh-target-2");
  const hold = (action:string, service:string) => execFileSync("./scripts/host-enrollment-fixture.sh",[action,service],{env:{...process.env,CLAWRIUM_HOSTOPS_PROJECT:project!}});
  hold("hold-operation","ssh-target");
  hold("hold-operation","ssh-target-2");
  let queued: string;
  try {
    const first = await startPainted(page, "ssh-target");
    const other = await startPainted(second, "ssh-target-2");
    queued = await startPainted(page, "ssh-target");
    await expect(page.locator(`[data-operation-id="${first}"]`)).toContainText(/Reinitialize.*running/);
    await expect(second.locator(`[data-operation-id="${other}"]`)).toContainText(/Reinitialize.*running/);
    await expect(page.locator(`[data-operation-id="${queued}"]`)).toContainText(/Reinitialize.*waiting/);
  } finally {
    hold("release-operation","ssh-target");
    hold("release-operation","ssh-target-2");
  }
  await expect(page.locator(`[data-operation-id="${queued}"]`)).toContainText(/Reinitialize.*succeeded/, { timeout: 20_000 });
  const compose = composeArgs(project!);
  process.env.CLAWRIUM_OPERATION_LIMIT = "1"; execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" }); execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  await expect.poll(async () => page.evaluate(async () => { try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; } }), { timeout: 15_000 }).toBe("healthy");
  const running = await startPainted(page, "ssh-target"); const waiting = await startPainted(second, "ssh-target-2");
  await expect(second.locator(`[data-operation-id="${waiting}"]`)).toContainText(/Reinitialize.*waiting/);
  execFileSync("docker", [...compose, "kill", "server"], { stdio: "ignore" }); execFileSync("docker", [...compose, "up", "-d", "server"], { stdio: "ignore" });
  await expect.poll(async () => page.evaluate(async () => { try { return (await (await fetch("/healthz")).json()).status; } catch { return "unavailable"; } }), { timeout: 15_000 }).toBe("healthy");
  await expect(page.locator(`[data-operation-id="${running}"]`)).toContainText(/Reinitialize.*interrupted/, { timeout: 15_000 });
  await expect(second.locator(`[data-operation-id="${waiting}"]`)).toContainText(/Reinitialize.*succeeded/, { timeout: 20_000 });
  execFileSync("docker", [...compose, "stop", "ssh-target-2"], { stdio: "ignore" }); const failed = await startPainted(second, "ssh-target-2");
  await expect(second.locator(`[data-operation-id="${failed}"]`)).toContainText(/Reinitialize.*failed/, { timeout: 20_000 });
  await expect(await openOperationLog(second, failed)).toContainText("the host could not be reached over SSH");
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
  await captureHostEvidence(page, "list");
  await openAddHost(page);
  await captureHostEvidence(page, "add");
  await page.screenshot({ path: test.info().outputPath("1125-hosts-add.png"), fullPage: false });
  const { setup } = await submitAddHost(page, "browser-1121-host", "ssh-target:2222");
  expect(setup).toBeTruthy();
  expect(setup).not.toMatch(/BEGIN (?:OPENSSH |RSA )?PRIVATE KEY/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base! });
  const script = page.locator('[data-i7n-name="hosts.terminal.setup"]');
  await script.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(script.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download script" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("clawrium-setup-browser-1121-host.sh");
  expect(readFileSync((await download.path())!, "utf8")).toBe(setup + "\n");
  const copiedSetup = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedSetup.trimEnd() === setup.trimEnd()).toBe(true);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "bash", "-s"], { input: copiedSetup, encoding: "utf8" });
  await openPendingHost(page, "browser-1121-host");
  await page.getByRole("button", { name: "Validate host" }).click();
  await expect(page.getByRole("status").filter({ hasText: "The machine is verified." })).toBeVisible();
  const initialized = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/initialize") && response.status() === 202);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  const initializedBody = await (await initialized).json() as { operation?: { id?: string } };
  const initializeID = initializedBody.operation?.id;
  expect(initializeID).toEqual(expect.any(String));
  await expectHostTab(page, "overview", initializeID);
  await expect(page.getByRole("link", { name: "View operation log" })).toHaveAttribute("href", new RegExp(initializeID!));
  await expect.poll(async () => {
    const response = await page.request.get(`${base}/api/hosts/browser-1121-host`);
    return response.ok() ? (await response.json()).host.actual_state : "missing";
  }, { timeout: 20_000 }).toBe("ready");
  // Labels are added after setup; later cases read them from every client.
  expect(await page.evaluate(async () => (await fetch("/api/hosts/browser-1121-host", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ labels: { surface: "browser", issue: "1121" } }) })).status)).toBe(200);
  await openHostDetail(page, "browser-1121-host");
  await captureHostEvidence(page, "overview");
  await page.screenshot({ path: test.info().outputPath("1125-hosts-detail.png"), fullPage: false });
  await expect(page.locator('[data-i7n-name="hosts.card.details"]')).toContainText("issue=1121, surface=browser");
  await openHostDetail(page, "browser-1121-host", "logs");
  await expect(page.locator(`[data-operation-id="${initializeID}"]`)).toContainText("Initialize host");
  await openOperationLog(page, initializeID!);
  await page.screenshot({ path: test.info().outputPath("1125-hosts-terminal.png"), fullPage: false });
  const apiHost = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  expect(apiHost).toMatchObject({ name: "browser-1121-host", kind: "host", address: "ssh-target:2222", labels: { surface: "browser", issue: "1121" }, desired_state: "ready", actual_state: "ready" });
  await page.goto(`${base}/settings`);
  await page.goto(`${base}/hosts`);
  await openHostDetail(page, "browser-1121-host");
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("browser-1121-host");
  await expect(page.getByText("ready", { exact: true }).first()).toBeVisible();
});

test("a signed-in browser @host-initialize shows enrollment rejection reasons", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  await submitAddHost(page, "browser-1121-unreachable", "missing-1121:22", "Shed machine");
  await openPendingHost(page, "browser-1121-unreachable");
  await expect(page.getByText("Shed machine")).toBeVisible();
  await expectValidationFailure(page, "host unreachable or setup script was not run");
});

test("a signed-in browser @host-initialize rejects a setup block that was not run", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/);
  await openAddHost(page);
  await submitAddHost(page, "browser-1121-skipped-setup", "ssh-target-2:2222");
  await openPendingHost(page, "browser-1121-skipped-setup");
  await expectValidationFailure(page, "host unreachable or setup script was not run");
  const saved = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-skipped-setup", { credentials: "same-origin" })).json()).host.actual_state);
  expect(saved).toBe("pending");
  await page.getByRole("button", { name: "Delete host", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete browser-1121-skipped-setup?" }).getByRole("button", { name: "Delete host", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "browser-1121-skipped-setup was deleted." })).toBeVisible();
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
  const { setup } = await submitAddHost(page, "browser-1121-unsupported", "ssh-unsupported:2222");
  execFileSync("docker", [...compose, "exec", "-T", "ssh-unsupported", "bash", "-s"], { input: setup, encoding: "utf8" });
  await openPendingHost(page, "browser-1121-unsupported");
  await expectValidationFailure(page, "unsupported platform found ubuntu/aarch64; supported platforms: ubuntu/x86_64");
});

test("a signed-in browser @host-initialize rejects a duplicate host name", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!);
  const signedIn = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/auth/sign-in") && response.status() === 200);
  await page.getByRole("button", { name: "Sign in" }).click(); await signedIn; await expect(page).toHaveURL(/\/sandboxes$/); await openAddHost(page);
  const dialog = page.getByRole("dialog", { name: "Add host" });
  await dialog.getByLabel("Name", { exact: true }).fill("browser-1121-host");
  await dialog.getByLabel("Address", { exact: true }).fill("ssh-target:2222");
  const duplicate = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/setup") && response.status() === 409);
  await dialog.getByRole("button", { name: "Add host", exact: true }).click(); await duplicate;
  await expect(dialog).toContainText("A host with this name already exists.");
});

test("a signed-in browser @host-initialize retries an initialized host without changing its identity", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  test.skip(!password, "requires isolated host-initialize fixture");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await openHostDetail(page, "browser-1121-host", "settings");
  const before = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-host", { credentials: "same-origin" })).json()).host);
  const retryID = await reinitialize(page, "browser-1121-host");
  await expectHostTab(page, "logs", retryID);
  await expectFocusedOperationLog(page, retryID);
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
  const { setup } = await submitAddHost(page, "browser-1121-identity", "ssh-identity:2222");
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-identity", "bash", "-s"], { input: setup, encoding: "utf8" });
  await openPendingHost(page, "browser-1121-identity");
  await page.getByRole("button", { name: "Validate host" }).click(); await expect(page.getByRole("status").filter({ hasText: "The machine is verified." })).toBeVisible();
  fixture(["set-machine-id", "ssh-identity", "fixture-machine-two"]);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "machine identity changed at this address; refusing to operate" })).toBeVisible();
  expect(await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1121-identity", { credentials: "same-origin" })).json()).host.actual_state)).not.toBe("ready");
});

test("a signed-in browser @host-initialize recovers a real preparation failure", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT;
  test.skip(!password || !project, "requires isolated host-initialize fixture");
  const fixture = (args: string[]) => execFileSync("./scripts/host-enrollment-fixture.sh", args, { env: { ...process.env, CLAWRIUM_HOSTOPS_PROJECT: project! }, encoding: "utf8" });
  const compose = composeArgs(project!);
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await openAddHost(page);
  const { setup } = await submitAddHost(page, "browser-1121-failing", "ssh-failing:2222");
  execFileSync("docker", [...compose, "exec", "-T", "ssh-failing", "bash", "-s"], { input: setup, encoding: "utf8" });
  await openPendingHost(page, "browser-1121-failing");
  const validated = page.waitForResponse((response) => response.url().endsWith("/api/hosts/browser-1121-failing/validate"));
  await page.getByRole("button", { name: "Validate host" }).click();
  const validation = await validated;
  expect(validation.status(), "validate response").toBe(200);
  await expect(page.getByRole("status").filter({ hasText: "The machine is verified." })).toBeVisible();
  fixture(["block-prepare", "ssh-failing", "clawrium"]);
  const submitted = page.waitForResponse(response => response.request().method() === "POST" && response.url().endsWith("/initialize"));
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  const response = await submitted;
  expect(response.status()).toBe(202);
  const failedID = (await response.json()).operation.id;
  await expectHostTab(page, "overview", failedID);
  await expect(page.locator('[data-i7n-name="hosts.callout.initialization-failure"]')).toContainText(/Initialization failed: .+/, {timeout:20_000});
  await page.getByRole("link",{name:"View operation log"}).click();
  await expectFocusedOperationLog(page, failedID);
  await expect(page.locator(`[data-operation-id="${failedID}"]`)).toContainText("failed");
  fixture(["clear-prepare-block", "ssh-failing", "clawrium"]);
  await openHostDetail(page, "browser-1121-failing", "settings");
  const retried = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/api/hosts/browser-1121-failing/operations") && response.status() === 202);
  await page.locator('[data-i7n-name="hosts.button.retry"]').click();
  const retryID = ((await (await retried).json()) as { id: string }).id;
  await expectHostTab(page, "logs", retryID);
  await expectFocusedOperationLog(page, retryID);
  await page.locator('[data-i7n-name="hosts.tab.overview"]').click();
  await expect(page.locator('[data-i7n-name="hosts.detail.summary"]').locator('[data-state="ready"]')).toBeVisible({ timeout: 20_000 });
});

test("a signed-in browser @host-initialize reads a GUI-created host consistently through HTTP and clawctl", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL; const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password || !clawctl || !config || !base, "requires isolated host-initialize fixture and built clawctl");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click();
  await openHostDetail(page, "browser-1121-host");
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
  await expect(page).toHaveURL(/\/sandboxes$/);
  const setup = await page.evaluate(async () => await (await fetch("/api/hosts/setup", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "http-1121-host", address: "ssh-target:2222", user: "clawrium", labels: { origin: "http" } }) })).json());
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target", "bash", "-s"], { input: setup.setup, encoding: "utf8" });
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
  await openHostDetail(page, "http-1121-host");
  await expectConnectivityAddress(page, "http-1121-host", "ssh-target:2222");
});

test("a signed-in browser @host-initialize renders a clawctl-created host", async ({ page }) => {
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD; const project = process.env.CLAWRIUM_HOSTOPS_PROJECT; const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL; const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password || !project || !clawctl || !config, "requires isolated host-initialize fixture and built clawctl");
  const env = { ...process.env, CLAWRIUM_CONFIG_DIR: config! };
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" }); execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  const created = execFileSync(clawctl!, ["host", "create", "cli-1121-host", "ssh-target-2:2222", "--user", "clawrium", "--label", "origin=cli"], { env, encoding: "utf8" });
  const enrollment = created.match(/^Enrollment ID: (.+)$/m)?.[1]; const setup = created.split(/^Run this setup script on .+$/m)[1]?.split(/^Enrollment ID: /m)[0]?.trim();
  expect(enrollment).toBeTruthy(); expect(setup).toBeTruthy();
  const compose = composeArgs(project!);
  execFileSync("docker", [...compose, "exec", "-T", "ssh-target-2", "bash", "-s"], { input: setup!, encoding: "utf8" });
  execFileSync(clawctl!, ["host", "validate", "cli-1121-host", enrollment!], { env, encoding: "utf8" }); execFileSync(clawctl!, ["host", "initialize", "cli-1121-host", enrollment!], { env, encoding: "utf8" });
  const described = execFileSync(clawctl!, ["host", "describe", "cli-1121-host"], { env, encoding: "utf8" });
  expect(described).toContain("Address: ssh-target-2:2222"); expect(described).toContain("Platform: ubuntu/x86_64"); expect(described).toContain("Actual state: ready");
  await page.goto(`${base}/sign-in`); await page.getByLabel("Password").fill(password!); await page.getByRole("button", { name: "Sign in" }).click(); await expect(page).toHaveURL(/\/sandboxes$/);
  await openHostDetail(page, "cli-1121-host"); await expectConnectivityAddress(page, "cli-1121-host", "ssh-target-2:2222");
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
  const read = async (host: string) => {
    const response = await page.request.get(`${base}/api/hosts/${encodeURIComponent(host)}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).host;
  };
  const waitOperation = async (host: string, id: string, status: string) => {
    await expect.poll(async () => (await read(host)).operations?.find((operation: { id: string }) => operation.id === id)?.status, { timeout: 30_000 }).toBe(status);
    return (await read(host)).operations.find((operation: { id: string }) => operation.id === id);
  };
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes$/);
  await openAddHost(page);
  execFileSync(clawctl!, ["server", "set", base!], { env, encoding: "utf8" });
  execFileSync(clawctl!, ["sign-in", "--password-stdin"], { env, input: password!, encoding: "utf8" });
  // Provision a test-owned host through the literal GUI so no previous test's
  // connection snapshot or identity pin becomes an input to this acceptance.
  const { setup } = await submitAddHost(page, "browser-1123-source", "ssh-target:2222");
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target", "bash", "-s"], { input: setup, encoding: "utf8" });
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "bash", "-s"], { input: setup, encoding: "utf8" });
  await openPendingHost(page, "browser-1123-source");
  fixture(["set-machine-id", "ssh-target", "browser-1123-target-one"]);
  fixture(["set-machine-id", "ssh-target-2", "browser-1123-target-two"]);
  await page.getByRole("button", { name: "Validate host", exact: true }).click();
  const initialized = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/initialize") && response.status() === 202);
  await page.getByRole("button", { name: "Initialize host", exact: true }).click();
  const initializedBody = await (await initialized).json() as { operation?: { id?: string }; id?: string };
  await expectHostTab(page, "overview", initializedBody.operation?.id || initializedBody.id);
  await expect.poll(async () => (await read("browser-1123-source"))?.actual_state, { timeout: 30_000 }).toBe("ready");
  await openHostDetail(page, "browser-1123-source", "settings");
  await captureHostEvidence(page, "settings");

  // A same-machine address, name, and label edit originates in the painted UI.
  const beforeMetadata = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-source/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string }>;
  await page.locator('[data-i7n-name="hosts.button.rename"]').click();
  await page.locator('[data-i7n-name="hosts.input.editor"]').fill("browser-1123-host");
  await captureHostEvidence(page, "rename");
  await page.locator('[data-i7n-name="hosts.button.save"]').click();
  await openHostDetail(page, "browser-1123-host", "settings");
  await page.locator('[data-i7n-name="hosts.button.change-address"]').click();
  await page.locator('[data-i7n-name="hosts.input.editor"]').fill("ssh-target-alias:2222");
  await captureHostEvidence(page, "address");
  await page.locator('[data-i7n-name="hosts.button.save"]').click();
  await page.locator('[data-i7n-name="hosts.button.edit-labels"]').click();
  await page.getByLabel("Label 1 key").fill("origin");
  await page.getByLabel("Label 1 value").fill("gui");
  await page.getByRole("button", { name: "Add label" }).click();
  await page.getByLabel("Label 2 key").fill("issue");
  await page.getByLabel("Label 2 value").fill("1123");
  await captureHostEvidence(page, "labels");
  await page.locator('[data-i7n-name="hosts.button.save"]').click();
  await expect(page.getByRole("status")).toHaveText("Host updated.");
  const gui = await read("browser-1123-host");
  expect(gui).toMatchObject({ name: "browser-1123-host", address: "ssh-target-alias:2222", labels: { origin: "gui", issue: "1123" } });
  expect(JSON.parse(execFileSync(clawctl!, ["host", "describe", "browser-1123-host", "--json"], { env, encoding: "utf8" })).host).toMatchObject({ name: gui.name, address: gui.address, labels: gui.labels });
  await openHostDetail(page, "browser-1123-host", "logs");
  await captureHostEvidence(page, "logs");

  // Metadata edits are durable operations too: open the literal terminal,
  // reload, and prove the same type/status record remains attached to the host.
  await expect.poll(async () => {
    const operations = await page.evaluate(async () =>
      (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
    ) as Array<{ id: string; type: string; status: string; lines?: string[]; entries?: Array<{ text: string }> }>;
    return operations.filter((operation) => !beforeMetadata.some((before) => before.id === operation.id));
  }, { timeout: 15_000 }).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: expect.any(String), type: "rename", status: "succeeded" }),
    expect.objectContaining({ id: expect.any(String), type: "change-address", status: "succeeded" }),
    expect.objectContaining({ id: expect.any(String), type: "edit-labels", status: "succeeded" }),
  ]));
  const metadataRecord = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string; type: string; status: string; lines?: string[]; entries?: Array<{ text: string }> }>;
  const metadataLog = metadataRecord.find((operation) => !beforeMetadata.some((before) => before.id === operation.id))!;
  expect(metadataLog.type).toBe("rename");
  expect(metadataLog.lines?.length).toBeGreaterThan(0);
  await expect(await openOperationLog(page, metadataLog.id)).toContainText(metadataLog.entries![0].text);
  await captureHostEvidence(page, "operation-log");
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("browser-1123-host");
  await page.reload();
  await openHostDetail(page, "browser-1123-host", "logs");
  await expect(page.locator(`[data-operation-id="${metadataLog.id}"]`)).toContainText(metadataLog.status);

  const beforeCheck = metadataRecord.map((operation) => operation.id);
  await openHostDetail(page, "browser-1123-host", "settings");
  await page.locator('[data-i7n-name="hosts.button.check"]').click();
  await expect(page.getByRole("status")).toHaveText("Host check completed.");
  await expect.poll(async () => {
    const operations = await page.evaluate(async () =>
      (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
    ) as Array<{ id: string; type: string; status: string; lines?: string[]; entries?: Array<{ text: string }> }>;
    return operations.find((operation) => !beforeCheck.includes(operation.id));
  }, { timeout: 30_000 }).toMatchObject({ id: expect.any(String), type: expect.any(String), status: "succeeded" });
  const checkLogs = await page.evaluate(async () =>
    (await (await fetch("/api/hosts/browser-1123-host/logs", { credentials: "same-origin" })).json()).operations,
  ) as Array<{ id: string; type: string; status: string; lines?: string[]; entries?: Array<{ text: string }> }>;
  const checkLog = checkLogs.find((operation) => !beforeCheck.includes(operation.id))!;
  expect(checkLog.type).toBe("check");
  expect(checkLog.lines?.length).toBeGreaterThan(0);
  await openHostDetail(page, "browser-1123-host", "logs");
  await expect(await openOperationLog(page, checkLog.id)).toContainText(checkLog.entries![0].text);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("browser-1123-host");

  await openHostDetail(page, "browser-1123-host", "overview");
  const paintedLabels = () => page.evaluate(() => ({
    path: location.pathname,
    heading: document.querySelector(".ds-app-topbar-subtitle")?.textContent,
    labels: Array.from(document.querySelectorAll("dt")).find(d => d.textContent === "Labels")?.nextElementSibling?.textContent,
  }));
  // HTTP and clawctl changes are immediately painted by the same signed-in page.
  const http = await page.evaluate(async () => (await (await fetch("/api/hosts/browser-1123-host", { method: "PATCH", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ labels: { origin: "http", issue: "1123" } }) })).json()).host);
  expect(http.labels).toEqual({ origin: "http", issue: "1123" });
  await expect.poll(paintedLabels).toMatchObject({ heading: "browser-1123-host", labels: "issue=1123, origin=http" });
  execFileSync(clawctl!, ["host", "edit", "browser-1123-host", "--label", "origin=cli"], { env, encoding: "utf8" });
  expect((await read("browser-1123-host")).labels).toEqual({ origin: "cli", issue: "1123" });
  await expect.poll(paintedLabels).toMatchObject({ heading: "browser-1123-host", labels: "issue=1123, origin=cli" });

  await openHostDetail(page, "browser-1123-host", "settings");

  // A different pinned identity requires a typed name; cancelling and rejecting leave the durable host alone.
  await page.locator('[data-i7n-name="hosts.button.change-address"]').click();
  await page.locator('[data-i7n-name="hosts.input.editor"]').fill("ssh-target-2:2222");
  await page.locator('[data-i7n-name="hosts.button.save"]').click();
  await expect(page.getByRole("dialog", { name: "Confirm machine identity" })).toBeVisible();
  await expect(page.getByText("Proposed address: ssh-target-2:2222", { exact: true })).toBeVisible();
  await captureHostEvidence(page, "identity");
  const before = await read("browser-1123-host");
  await page.keyboard.press("Escape");
  expect(await read("browser-1123-host")).toMatchObject({ address: before.address, labels: before.labels });
  await page.locator('[data-i7n-name="hosts.button.change-address"]').click();
  await page.locator('[data-i7n-name="hosts.input.editor"]').fill("ssh-target-2:2222");
  await page.locator('[data-i7n-name="hosts.button.save"]').click();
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
  await page.locator('[data-i7n-name="hosts.button.reinitialize"]').click();
  const reinitializeDialog = page.getByRole("dialog", { name: "Reinitialize browser-1123-host?", exact: true });
  await expect(reinitializeDialog).toBeVisible();
  await captureHostEvidence(page, "reapply");
  await reinitializeDialog.getByRole("button", { name: "Reinitialize", exact: true }).click();
  const { id: reinitializeID } = await (await reinitialize).json() as { id: string };
  await expectHostTab(page, "logs", reinitializeID);
  await expectFocusedOperationLog(page, reinitializeID);
  await expect(page.locator(`[data-operation-id="${reinitializeID}"]`)).toBeVisible();
  await expect(waitOperation("browser-1123-host", reinitializeID, "succeeded")).resolves.toMatchObject({ actual_state: { configuration: "initialized" } });
  execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "test", "-s", "/home/clawrium/.config/clawrium/host-state.json"]);
  expect(execFileSync("docker", [...composeArgs(project!), "exec", "-T", "ssh-target-2", "stat", "-c", "%a", "/home/clawrium/.config/clawrium/host-state.json"], { encoding: "utf8" }).trim()).toBe("600");

  await page.locator('[data-i7n-name="hosts.tab.settings"]').click();
  const keyDir = execFileSync("mktemp", ["-d"], { encoding: "utf8" }).trim();
  try {
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", `${keyDir}/unrelated`], { encoding: "utf8" });
    fixture(["add-authorized-key", "ssh-target-2", "clawrium"], execFileSync("cat", [`${keyDir}/unrelated.pub`], { encoding: "utf8" }));
    const rotateSuccess = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/rotate-key") && response.status() === 202);
    await page.locator('[data-i7n-name="hosts.button.rotate-key"]').click();
    const rotateDialog = page.getByRole("dialog", { name: "Rotate the key of browser-1123-host?", exact: true });
    await expect(rotateDialog).toBeVisible();
    await captureHostEvidence(page, "key-replace");
    await rotateDialog.getByRole("button", { name: "Rotate key", exact: true }).click();
    const { id: rotatedID } = await (await rotateSuccess).json() as { id: string };
    await expectHostTab(page, "logs", rotatedID);
    await expectFocusedOperationLog(page, rotatedID);
    await expect(page.locator(`[data-operation-id="${rotatedID}"]`)).toBeVisible();
    const rotated = await waitOperation("browser-1123-host", rotatedID, "succeeded");
    expect(rotated).toMatchObject({ actual_state: { new_key: "works", old_key: "retired", rotation: "complete" } });
    fixture(["install-retire-barrier"]);
    const rotatePartial = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith("/rotate-key") && response.status() === 202);
    await openHostDetail(page, "browser-1123-host", "settings");
    await page.locator('[data-i7n-name="hosts.button.rotate-key"]').click();
    await expect(rotateDialog).toBeVisible();
    await rotateDialog.getByRole("button", { name: "Rotate key", exact: true }).click();
    const { id: partialID } = await (await rotatePartial).json() as { id: string };
    await expectHostTab(page, "logs", partialID);
    await expectFocusedOperationLog(page, partialID);
    await expect(page.locator(`[data-operation-id="${partialID}"]`)).toBeVisible();
    fixture(["wait-retire-barrier"]);
    fixture(["block-authorized-key-writes", "ssh-target-2", "clawrium"]);
    fixture(["release-retire-barrier"]);
    const partial = await waitOperation("browser-1123-host", partialID, "failed");
    expect(partial).toMatchObject({ actual_state: { new_key: "works", rotation: "incomplete" } });
    const partialRow = page.locator(`[data-operation-id="${partialID}"]`);
    await expect(partialRow).toContainText("failed");
    const partialLog = await openOperationLog(page, partialID);
    await expect(partialLog).toContainText("new managed key works; prior managed key retirement is incomplete");
    const visible = await page.locator("body").innerText();
    expect(visible).not.toMatch(/\/var\/lib\/clawrium|BEGIN OPENSSH PRIVATE KEY|ssh-ed25519 AAAA/);
  } finally {
    fixture(["allow-authorized-key-writes", "ssh-target-2", "clawrium"]);
    fixture(["remove-retire-barrier"]);
    execFileSync("rm", ["-rf", keyDir]);
  }
});
