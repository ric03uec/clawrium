import { expect, test } from "@playwright/test";

const base = process.env.CLAWRIUM_CATALOGUE_BASE_URL ?? process.env.CLAWRIUM_LIVE_BASE_URL ?? "http://127.0.0.1:31801";

test("catalogue shows the danger action list and searchable picker at desktop and narrow widths", async ({ page }) => {
  await page.route("**/api/auth/session", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "{}" }),
  );
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`${base}/catalogue`, { waitUntil: "domcontentloaded" });
  await expect(page.locator('[data-i7n-component="action-list"][data-tone="danger"]')).toBeVisible();
  await expect(page.getByText("Remove preview data", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-desktop.png"), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-narrow.png"), fullPage: true });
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
  await page.screenshot({ path: test.info().outputPath("1144-catalogue-picker-narrow.png"), fullPage: true });
  await desktopPicker.getByText("Nova", { exact: true }).click();
  await desktopPicker.getByRole("button", { name: "Select" }).click();
  await expect(page.getByText("Selected: Nova", { exact: true })).toBeVisible();
});
