import { expect, test } from "@playwright/test";
import { execFileSync, spawn } from "node:child_process";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;

test.skip(!base, "requires the isolated GUI integration server");

test("the real browser receives the exported sign-in surface", async ({ page }) => {
  await page.goto(`${base}/sign-in`);
  await expect(page.getByText("Admin sign in")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();

});

test("the real browser renders the approved shell across routes and persists its collapse choice", async ({ page }) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  for (const route of ["/hosts", "/agents", "/providers", "/integrations", "/settings", "/catalogue"]) {
    await page.goto(`${base}${route}`);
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

test("a signed-in browser follows host history across navigation", async ({ page }) => {
  test.setTimeout(60_000);
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const probe = process.env.CLAWRIUM_TEST_RAW_PROBE;
  const clawctl = process.env.CLAWRIUM_HOSTOPS_CLAWCTL;
  const config = process.env.CLAWRIUM_HOSTOPS_CONFIG_DIR;
  test.skip(!password, "requires isolated host-operation fixture");
  test.skip(!clawctl || !config, "requires built clawctl fixture");
  const operationBodies: string[] = [];
  const operationBodyReads: Promise<void>[] = [];
  page.on("response", async (response) => {
    if (response.url().includes("/api/hosts/") && response.request().method() === "GET") {
      operationBodyReads.push(response.text().then((body) => { operationBodies.push(body); }));
    }
  });
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByLabel("Test host name").fill("ssh-target");
  await page.getByRole("button", { name: "Enroll test host" }).click();
  const cli = (args: string[], input?: string) => execFileSync(clawctl!, args, { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! }, input, encoding: "utf8" });
  cli(["server", "set", base!]); cli(["sign-in", "--password-stdin"], password!);
  const apiID = await page.evaluate(async () => (await (await fetch("/api/hosts/ssh-target/operations", { method: "POST", credentials: "same-origin" })).json()).id);
  const apiRow = page.locator(`[data-operation-id="${apiID}"]`);
  await expect(apiRow.getByText("initialize running", { exact: true })).toBeVisible();
  expect(cli(["host", "logs", "ssh-target"])).toContain(apiID);
  await expect(apiRow.getByText("initialize succeeded", { exact: true })).toBeVisible({ timeout: 15000 });
  await page.goto(`${base}/settings`);
  await page.goto(`${base}/hosts`);
  await page.getByLabel("Test host name").fill("ssh-target");
  await expect(page.locator(`[data-operation-id="${apiID}"]`)).toBeVisible();
  const beforeCLI = await page.locator("[data-operation-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-operation-id")));
  const child = spawn(clawctl!, ["host", "initialize", "ssh-target"], { env: { ...process.env, CLAWRIUM_CONFIG_DIR: config! } });
  await expect(page.locator("[data-operation-id]")).toHaveCount(beforeCLI.length + 1, { timeout: 15000 });
  const cliID = await page.locator("[data-operation-id]").evaluateAll((rows, known) => rows.map((row) => row.getAttribute("data-operation-id")).find((id) => !known.includes(id))!, beforeCLI);
  const cliRow = page.locator(`[data-operation-id="${cliID}"]`);
  await expect(cliRow.getByText("initialize running", { exact: true })).toBeVisible();
  await new Promise<void>((resolve, reject) => child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`clawctl exited ${code}`))));
  await expect(cliRow.getByText("initialize succeeded", { exact: true })).toBeVisible();
  const beforeUI = await page.locator("[data-operation-id]").evaluateAll((rows) => rows.map((row) => row.getAttribute("data-operation-id")));
  await page.getByRole("button", { name: "Initialize" }).click();
  await expect(page.locator("[data-operation-id]")).toHaveCount(beforeUI.length + 1, { timeout: 15000 });
  const uiID = await page.locator("[data-operation-id]").evaluateAll((rows, known) => rows.map((row) => row.getAttribute("data-operation-id")).find((id) => !known.includes(id))!, beforeUI);
  const uiRow = page.locator(`[data-operation-id="${uiID}"]`);
  await expect(uiRow.getByText("initialize running", { exact: true })).toBeVisible();
  await expect(uiRow.getByText("initialize succeeded", { exact: true })).toBeVisible({ timeout: 15000 });
  expect(cli(["host", "logs", "ssh-target"])).toContain(uiID);
  if (probe) {
    await Promise.all(operationBodyReads);
    expect(operationBodies.length).toBeGreaterThan(0);
    expect(operationBodies.join("\n")).not.toContain(probe);
    await expect(page.locator("body")).not.toContainText(probe);
  }
});
