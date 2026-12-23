// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { captureScreen, missingCaptures, screenCaptures } from "./screen-captures";

const directories: string[] = [];
const directory = () => {
  const created = mkdtempSync(join(tmpdir(), "captures-"));
  directories.push(created);
  return created;
};
afterEach(() => {
  delete process.env.CLAWRIUM_CAPTURE_DIR;
  for (const each of directories.splice(0)) rmSync(each, { recursive: true, force: true });
});

function fakePage() {
  let size = { width: 800, height: 600 };
  const widths: number[] = [];
  const page = {
    viewportSize: () => size,
    setViewportSize: async (next: typeof size) => void (size = next),
    evaluate: async () => undefined,
    screenshot: async ({ path }: { path: string }) => {
      widths.push(size.width);
      writeFileSync(path, "");
    },
  };
  return { page: page as unknown as Parameters<typeof captureScreen>[0], widths, size: () => size };
}

it("captures every agreed screen at both widths and reports what is missing", async () => {
  const target = directory();
  process.env.CLAWRIUM_CAPTURE_DIR = target;
  const { page, widths, size } = fakePage();
  const names = Object.keys(screenCaptures) as (keyof typeof screenCaptures)[];
  expect(missingCaptures(target)).toHaveLength(names.length * 2);
  await captureScreen(page, "providers-list");
  expect(widths).toEqual([1440, 390]);
  expect(size()).toEqual({ width: 800, height: 600 });
  expect(missingCaptures(target, ["providers-list"])).toEqual([]);
  for (const name of names) await captureScreen(page, name);
  expect(missingCaptures(target)).toEqual([]);
});

it("covers the provider pages, the agent pages and the Agents tab, dialogs included", () => {
  const names = Object.keys(screenCaptures);
  for (const area of ["provider", "agent", "sandbox-agents"]) {
    expect(names.some((name) => name.startsWith(area))).toBe(true);
    expect(names.some((name) => name.startsWith(area) && name.endsWith("-dialog"))).toBe(true);
  }
});

it("takes nothing unless a capture directory is set", async () => {
  const { page, widths } = fakePage();
  await captureScreen(page, "agents-list");
  expect(widths).toEqual([]);
});
