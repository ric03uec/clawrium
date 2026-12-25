// The two guided create flows (#1211), driven as an operator does, for the
// specs that need a sandbox or an agent made in the browser.
import { expect, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.locator("main").getByRole("button", { name, exact: true });
// Claude Code is marked by a letter, which its label's text begins with.
export const agentType = (page: Page, label: string) =>
  page.getByRole("group", { name: "Agent type", exact: true }).locator("label")
    .filter({ hasText: new RegExp(`^(C(?=Claude))?${label}`) }).getByRole("radio");
// On the Providers step a chosen row says or offers the default.
export const providerChoice = (page: Page, name: string) => page.locator("fieldset > div").filter({ hasText: name });

// The sandbox flow's first step, ending on its Agent step.
export async function createSandbox(page: Page, name: string) {
  await page.getByLabel("Name", { exact: true }).fill(name);
  await button(page, "Create sandbox and continue").click();
  await expect(page).toHaveURL(/\/sandboxes\/new\/\?step=agent&sandbox=/);
}

// From the Agent step, ending on the Providers step. Only what is given is set.
export async function createAgent(page: Page, agent: { name: string; type?: string; version?: string; description?: string }) {
  if (agent.type) await agentType(page, agent.type).check();
  await page.getByLabel("Name", { exact: true }).fill(agent.name);
  if (agent.version !== undefined) await page.getByLabel("Version", { exact: true }).fill(agent.version);
  if (agent.description !== undefined) await page.getByLabel(/^Description/).fill(agent.description);
  await button(page, "Create agent and continue").click();
  await expect(page).toHaveURL(/step=providers/);
}

export async function chooseProviders(page: Page, names: string[], preferred?: string) {
  for (const name of names) await providerChoice(page, name).getByRole("checkbox").check();
  if (!preferred) return;
  const asDefault = page.getByRole("button", { name: `Set ${preferred} as default`, exact: true });
  if (await asDefault.count()) await asDefault.click();
  await expect(providerChoice(page, preferred)).toContainText("Default");
}

// The agent flow's last step, ending on the new agent's page.
export async function openAgent(page: Page) {
  await button(page, "Done — open the agent").click();
  await expect(page).toHaveURL(/\/agents\/(?!new)[^/?]+\/$/);
}
