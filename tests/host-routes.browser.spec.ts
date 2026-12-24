import { expect, test } from "@playwright/test";

const base = process.env.CLAWRIUM_LIVE_BASE_URL;
const password = process.env.CLAWRIUM_HOSTOPS_PASSWORD;

test("host list and direct tab addresses survive reload and handle a missing host @host-status @host-1151", async ({
  page,
}) => {
  test.skip(!base || !password, "requires the owned signed-in host fixture");
  await page.goto(`${base}/sign-in`);
  await page.getByLabel("Password").fill(password!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sandboxes\/?$/);
  await page.goto(`${base}/hosts/`);
  const inventory = page.locator('[data-i7n-name="hosts.table.list"]');
  const headings = inventory.getByRole("columnheader");
  await expect(headings.nth(0)).toContainText(/name|host/i);
  await expect(headings.nth(1)).toContainText(/address/i);
  await expect(headings.nth(2)).toContainText(/status/i);
  await expect(
    inventory.getByRole("columnheader", { name: /sandboxes/i }),
  ).toBeVisible();
  await inventory
    .getByRole("link", { name: "ssh-target", exact: true })
    .click();
  await expect(page).toHaveURL(/\/hosts\/ssh-target(?:\/overview)?\/?$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  for (const tab of ["overview", "sandboxes", "logs", "settings"]) {
    await page.goto(`${base}/hosts/ssh-target/${tab}/`);
    await page.reload();
    await expect(
      page.locator(`[data-i7n-name="hosts.tab.${tab}"]`),
    ).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: "ssh-target", exact: true }).first(),
    ).toBeVisible();
    if (tab === "overview") {
      const details = page.locator('[data-i7n-name="hosts.card.details"]');
      await expect(details).toContainText("Address");
      await expect(details).toContainText("Machine identity");
      await expect(
        page.getByRole("button", { name: "Install a sandbox" }),
      ).toHaveCount(0);
    }
  }
  await page.goto(`${base}/hosts/absent-1151-host/overview/`);
  await expect(page.locator("main")).toContainText(
    /host not found|host does not exist/i,
  );
  await page
    .getByRole("link", { name: /all hosts|back to hosts/i })
    .first()
    .click();
  await expect(
    inventory.getByRole("link", { name: "ssh-target", exact: true }),
  ).toBeVisible();
});
