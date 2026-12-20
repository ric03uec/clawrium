import { expect, test } from "@playwright/test";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;

test.skip(!base, "requires the isolated GUI integration server");

test("the real browser receives the sign-in surface and protected-route redirect", async ({ page }) => {
  await page.goto(`${base}/sign-in`);
  await expect(page.getByText("Admin sign in")).toBeVisible();
  await expect(page.getByLabel("Password")).toBeVisible();

  await page.goto(`${base}/hosts`);
  await expect(page).toHaveURL(/\/sign-in/);
  await expect(page.getByText("Admin sign in")).toBeVisible();
});
