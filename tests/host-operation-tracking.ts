import { expect, type Page } from "@playwright/test";

type Operation = {
  id: string;
  status: string;
  lines: string[];
  started_at: string;
  duration_ms?: number;
};

export type OperationClient = {
  name: string;
  logs: (host: string) => string;
};

export type TrackedOperation = {
  host: string;
  id: string;
  type: string;
  startedLine: string;
  succeededLine?: string;
};

// This is the shared sandbox assertion: an operation is identified by its
// returned ID, never by its list position or similar text. It deliberately
// reads each literal client surface so a new sandbox test can reuse it.
export async function expectOperationAcrossClients(
  page: Page,
  clients: OperationClient[],
  operation: TrackedOperation,
  status: string,
) {
  const read = () => page.evaluate(async ({ hostName, operationID }) => {
    const body = await (await fetch(`/api/hosts/${encodeURIComponent(hostName)}/logs`, { credentials: "same-origin" })).json();
    return body.operations.find((operation: { id: string }) => operation.id === operationID);
  }, { hostName: operation.host, operationID: operation.id }) as Promise<Operation | undefined>;

  // A step line can say "succeeded" before the operation itself does, so wait
  // on the record rather than on the text of the painted row.
  let record: Operation | undefined;
  await expect.poll(async () => (record = await read()), { timeout: 15_000 }).toMatchObject({ id: operation.id, status });
  expect(record?.lines).toContain(operation.startedLine);
  expect(record?.started_at).toBeTruthy();
  if (status === "succeeded") {
    expect(record?.duration_ms).toBeGreaterThan(0);
    if (operation.succeededLine) expect(record?.lines).toContain(operation.succeededLine);
  }

  const row = page.locator(`[data-operation-id="${operation.id}"]`);
  const label = { initialize: "Initialize host", reinitialize: "Reinitialize" }[operation.type] || operation.type;
  await expect(row).toContainText(label);
  await expect(row).toContainText(status);

  for (const client of clients) {
    const logs = client.logs(operation.host);
    expect(logs, client.name).toContain(`${operation.id} ${operation.type} ${status}`);
    expect(logs, client.name).toContain(operation.startedLine);
    if (status === "succeeded" && operation.succeededLine) expect(logs, client.name).toContain(operation.succeededLine);
  }
}

export async function interruptAndRetryAtSelectedStep(options: {
  interrupt: () => void;
  waitForReady: () => Promise<void>;
  reopen: () => Promise<void>;
  assertInterrupted: () => Promise<void>;
  release: () => void;
  retry: () => Promise<void>;
}) {
  let released = false;
  try {
    options.interrupt();
    await options.waitForReady();
    await options.reopen();
    await options.assertInterrupted();
    options.release();
    released = true;
    await options.retry();
  } finally {
    // A failed assertion must not leave the shared owned target held.
    if (!released) options.release();
  }
}
