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

export async function openHostDetail(page: import("@playwright/test").Page, name: string) {
  const row = page.getByRole("button", { name, exact: true });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => page.evaluate(async (host) => {
    const response = await fetch(`/api/hosts/${encodeURIComponent(host)}`, { credentials: "same-origin" });
    return response.ok ? (await response.json()).host.name : "";
  }, name), { timeout: 15_000 }).toBe(name);
  await row.click();
  await expect(page.getByRole("dialog", { name })).toBeVisible({ timeout: 15_000 });
}
