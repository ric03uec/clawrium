import { expect, test } from "@playwright/test";

const base = process.env.CLAWRIUM_CATALOGUE_BASE_URL ?? process.env.CLAWRIUM_LIVE_BASE_URL ?? "http://127.0.0.1:31801";

test("catalogue shows the danger action list and searchable picker at desktop and narrow widths", async ({ page }) => {
  const password = process.env.CLAWRIUM_LIVE_SHELL_PASSWORD;
  if (password && base === process.env.CLAWRIUM_LIVE_BASE_URL) {
    await page.goto(`${base}/sign-in`);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/sandboxes\/?$/);
  } else {
    // The static-export fixture has no authentication service.
    await page.route("**/api/auth/session", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
    );
  }
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${base}/catalogue`, { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-i7n-component="action-list"][data-tone="danger"]')).toBeVisible();
  await expect(page.getByText("Remove preview data", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-desktop.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("link", { name: "Hosts" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeEnabled();
  await page.getByRole("link", { name: "Hosts" }).click();
  await expect(page).toHaveURL(/\/hosts\/?$/);
  await page.goto(`${base}/catalogue`, { waitUntil: "domcontentloaded" });
  const closedNarrowMetrics = await page.evaluate(() => {
    const bounds = (selector: string) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect ? { left: rect.left, right: rect.right, width: rect.width } : null;
    };
    return {
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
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
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-narrow.png") });
  await page.setViewportSize({ width: 1440, height: 960 });

  await page.getByRole("button", { name: "Choose preview agent" }).click();
  const desktopPicker = page.getByRole("dialog", { name: "Choose preview agent" });
  await expect(desktopPicker).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-picker-desktop.png"), fullPage: true });
  await expect(desktopPicker.getByText("Atlas", { exact: true })).toBeVisible();
  await expect(desktopPicker.getByText("Nova", { exact: true })).toBeVisible();
  await desktopPicker.getByRole("searchbox", { name: "Search items" }).fill("Nova");
  await expect(desktopPicker.getByText("Atlas", { exact: true })).toHaveCount(0);
  await expect(desktopPicker.getByText("Nova", { exact: true })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  const openNarrowMetrics = await page.evaluate(() => {
    const rect = document.querySelector('[data-i7n-component="picker-dialog"]')?.getBoundingClientRect();
    return { innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth, picker: rect && { left: rect.left, right: rect.right, width: rect.width } };
  });
  expect(openNarrowMetrics.innerWidth).toBe(390);
  expect(openNarrowMetrics.picker).not.toBeNull();
  expect(openNarrowMetrics.picker!.left).toBeGreaterThanOrEqual(0);
  expect(openNarrowMetrics.picker!.right).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-picker-narrow.png") });
  await desktopPicker.getByText("Nova", { exact: true }).click();
  await desktopPicker.getByRole("button", { name: "Select" }).click();
  await expect(page.getByText("Selected: Nova", { exact: true })).toBeVisible();
});
