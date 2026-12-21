import { expect, test } from "@playwright/test";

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
  const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;
  const probe = process.env.CLAWRIUM_TEST_RAW_PROBE;
  test.skip(!password, "requires isolated host-operation fixture");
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
  await page.getByRole("button", { name: "Initialize" }).click();
  await expect(page.getByText("initialize running", { exact: true })).toBeVisible();
  await page.goto(`${base}/settings`);
  await page.goto(`${base}/hosts`);
  await page.getByLabel("Test host name").fill("ssh-target");
  await expect(page.getByText("workflow initialize started")).toBeVisible();
  await expect(page.getByText("initialize succeeded", { exact: true })).toBeVisible({ timeout: 15000 });
  if (probe) {
    await Promise.all(operationBodyReads);
    expect(operationBodies.length).toBeGreaterThan(0);
    expect(operationBodies.join("\n")).not.toContain(probe);
    await expect(page.locator("body")).not.toContainText(probe);
  }
});
