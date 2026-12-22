import { expect, type Page } from "@playwright/test";

type Operation = {
  id: string;
  status: string;
  lines: string[];
  started_at: string;
  duration_ms?: number;
};

type CLI = (args: string[], input?: string) => string;

// This is the shared sandbox assertion: an operation is identified by its
// returned ID, never by its list position or similar text. It deliberately
// reads each literal client surface so a new sandbox test can reuse it.
export async function expectOperationAcrossClients(
  page: Page,
  cli: CLI,
  host: string,
  id: string,
  status: string,
) {
  const record = await page.evaluate(async ({ hostName, operationID }) => {
    const body = await (await fetch(`/api/hosts/${encodeURIComponent(hostName)}/logs`, { credentials: "same-origin" })).json();
    return body.operations.find((operation: { id: string }) => operation.id === operationID);
  }, { hostName: host, operationID: id }) as Operation | undefined;

  expect(record).toMatchObject({ id, status });
  expect(record?.lines).toContain("workflow initialize started");
  expect(record?.started_at).toBeTruthy();
  if (status === "succeeded") {
    expect(record?.duration_ms).toBeGreaterThan(0);
    expect(record?.lines).toContain("workflow initialize succeeded");
  }

  const row = page.locator(`[data-operation-id="${id}"]`);
  await expect(row.getByRole("button")).toContainText("initialize");
  await expect(row).toContainText(status);

  const logs = cli(["host", "logs", host]);
  expect(logs).toContain(`${id} initialize ${status}`);
  expect(logs).toContain("workflow initialize started");
  if (status === "succeeded") expect(logs).toContain("workflow initialize succeeded");
}
