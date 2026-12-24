import { expect } from "@playwright/test";

export const composeArgs = (project: string) => [
  "compose", "-p", project,
  "-f", "build/docker-compose.yml",
  "-f", "build/docker-compose.test.yml",
  "-f", "build/docker-compose.host-operations.yml",
  ...(process.env.CLAWRIUM_VERIFIER_IMAGE ? ["-f", "build/docker-compose.verifier.yml"] : []),
  ...(process.env.CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE ? ["-f", process.env.CLAWRIUM_HOSTOPS_COMPOSE_OVERRIDE] : []),
  "--env-file", "/dev/null",
];

// What can be picked in a picker dialog: the button in each row of its list.
export const pickerChoices = (dialog: import("@playwright/test").Locator) =>
  dialog.getByRole("list", { name: "Items" }).getByRole("button");

export type HostTab = "overview" | "sandboxes" | "logs" | "settings";

// Host detail is now a routable operator surface. Always enter it through the
// painted inventory link rather than manufacturing its address in a test.
export async function openHostDetail(
  page: import("@playwright/test").Page,
  name: string,
  tab: HostTab = "overview",
) {
  // Callers commonly invoke this immediately after submitting sign-in. Do not
  // replace that navigation with the inventory navigation: wait until the
  // authenticated redirect has completed before following the painted row.
  if (new URL(page.url()).pathname === "/sign-in")
    await expect(page).toHaveURL(/\/sandboxes\/?$/, { timeout: 15_000 });
  const origin = new URL(page.url()).origin;
  await page.goto(`${origin}/hosts/`);
  const row = page
    .locator('[data-i7n-name="hosts.table.list"]')
    .getByRole("link", { name, exact: true });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" });
    return response.ok ? (await response.json()).host.name : "";
  }, name), { timeout: 15_000 }).toBe(name);
  const href = await row.getAttribute("href");
  expect(href).toBeTruthy();
  await row.click();
  await expect(page).toHaveURL(new URL(href!, origin).toString());
  const requestedTab = page.locator(`[data-i7n-name="hosts.tab.${tab}"]`);
  await expect(requestedTab).toBeVisible({ timeout: 15_000 });
  if (tab !== "overview") {
    const tabHref = await requestedTab.getAttribute("href");
    expect(tabHref).toBeTruthy();
    await requestedTab.click();
    await expect(page).toHaveURL(new URL(tabHref!, origin).toString());
  }
}
