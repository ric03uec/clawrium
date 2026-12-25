// The set of screen captures every GUI issue of v26.12.5 supplies for the
// provider pages, the agent pages, the sandbox's Agents tab and agents on hosts, so that each
// produces the same set. Each name is captured at a desktop and a narrow width,
// with the page populated and, for dialogs, the dialog open.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Locator, Page } from "@playwright/test";

export const screenCaptures = {
  "providers-list": "Providers list with every provider type",
  "provider-add-types": "Add provider page, the four types with their marks",
  "provider-add-openrouter": "Add provider page, OpenRouter list fetched and a model picked",
  "provider-add-chatgpt": "Add provider page, ChatGPT sign-in file chosen",
  "provider-add-api-key": "Add provider page, API key chosen",
  "provider-detail": "Provider page with its default model and agents",
  "provider-replace-credential-dialog": "Replace credential dialog",
  "provider-default-model-dialog": "Edit default model dialog",
  "provider-edit-dialog": "Edit description and labels dialog",
  "provider-remove-dialog": "Remove provider confirmation naming agents and hosts",
  "agents-list": "Agents list across sandboxes",
  "agent-create": "Create agent page, filled in",
  "agent-create-type-unavailable": "Create agent flow with a type the sandbox already has, and where it is",
  "agent-overview": "Agent page, Overview tab",
  "agent-providers": "Agent page, Providers tab with the default marked",
  "agent-providers-warning": "Providers tab of a Failed agent listing a removed provider",
  "agent-add-provider-dialog": "Add provider picker dialog",
  "agent-settings": "Agent page, Settings tab with the danger zone",
  "agent-rename-dialog": "Rename agent dialog",
  "agent-version-dialog": "Change version dialog",
  "agent-description-dialog": "Edit description dialog",
  "agent-delete-dialog": "Delete agent confirmation naming hosts",
  "sandbox-agents": "Sandbox Agents tab with its agent and the disabled Add agent action",
  "sandbox-agents-sync-needed": "Sandbox Agents tab with the notice that hosts need a sync",
  "sandbox-agents-delete-dialog": "Delete agent confirmation from the Agents tab",
  "sandbox-hosts-warning": "Sandbox Hosts tab installed with a warning about an agent with no provider",
  "sandbox-hosts-failure": "Sandbox Hosts tab with a failed operation naming the agent and the step",
  "host-sandbox-agents": "Host page listing its sandboxes with their agents",
  "agent-create-pi": "Create agent page with Pi chosen, each type shown with its logo",
  "agents-list-mixed": "Agents list with a Codex and a Pi agent in one sandbox",
  "host-sandbox-agents-mixed": "Host page listing a sandbox with a Codex and a Pi agent",
  "agent-create-claude-code": "Create agent page with Claude Code chosen",
  "agents-list-trio": "Agents list with a Codex, a Pi and a Claude Code agent in one sandbox",
} as const;

export type ScreenCapture = keyof typeof screenCaptures;

export const captureViewports = {
  desktop: { width: 1440, height: 960 },
  narrow: { width: 390, height: 844 },
} as const;

export const captureFiles = (name: ScreenCapture) =>
  Object.keys(captureViewports).map((width) => `${name}-${width}.png`);

export const missingCaptures = (
  directory: string,
  names = Object.keys(screenCaptures) as ScreenCapture[],
) =>
  names.flatMap(captureFiles).filter((file) => !existsSync(join(directory, file)));

// Call once the page has settled. Does nothing unless CLAWRIUM_CAPTURE_DIR is
// set. Viewport captures, so an overflowing narrow page cannot widen the image.
export async function captureScreen(page: Page, name: ScreenCapture, subject?: Locator) {
  const directory = process.env.CLAWRIUM_CAPTURE_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  const original = page.viewportSize();
  for (const [width, viewport] of Object.entries(captureViewports)) {
    await page.setViewportSize(viewport);
    if (subject) await subject.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    // Let the resized page paint, or part of the image can be blank.
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await page.screenshot({ path: join(directory, `${name}-${width}.png`), animations: "disabled" });
  }
  if (original) await page.setViewportSize(original);
}
