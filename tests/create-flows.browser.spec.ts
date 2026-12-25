// #1211 browser acceptance: creating a sandbox or an agent is a guided flow. It
// runs against the exported GUI with the HTTP interface answered here, so that
// each refusal and failure can be set up exactly. The same path against a real
// server is in agent-hosts.browser.spec.ts (@gui-1211).
import { expect, test, type Page, type Route } from "@playwright/test";
import { base, records, serve } from "./answered-api";
import { agentType, chooseProviders, createAgent, createSandbox, providerChoice } from "./create-flow";
import { pickerChoices } from "./browser-fixture";

// Signed in against a real server, its pages and records are its own.
test.skip(Boolean(process.env.CLAWRIUM_LIVE_SHELL_PASSWORD), "answers the HTTP interface itself");

type Held = { name: string; type: string; default: boolean; removed?: boolean };
type Agent = { name: string; identifier: string; type: string; version: string; description: string; default_provider: string; sandbox: { name: string; identifier: string }; providers: Held[] } & Record<string, unknown>;
type Box = { name: string; identifier: string; hosts: Record<string, unknown>[] } & Record<string, unknown>;
type Sent = { method: string; path: string; body: Record<string, unknown> };

const kinds = [
  { type: "codex", label: "Codex", provider_types: ["codex-api-key", "codex-chatgpt"], default_version: "1.0.0" },
  { type: "pi", label: "Pi", provider_types: ["claude-api-key", "codex-api-key"], default_version: "2.0.0" },
  { type: "claude-code", label: "Claude Code", provider_types: ["claude-api-key"], default_version: "3.0.0" },
];
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const provider = (name: string, type = "codex-api-key") => ({ ...records().provider, name, type });
const sandbox = (name: string) => ({ ...records().sandbox, name, identifier: slug(name), max_install_count: 3 }) as unknown as Box;
const edge = { id: "h-edge", name: "h-edge", display_name: "edge", address: "edge.test:22", readiness: "ready" };

// A server that keeps what it is sent and refuses what the kernel refuses.
async function server(page: Page, start: { sandboxes?: string[]; providers?: ReturnType<typeof provider>[]; hosts?: typeof edge[] } = {}) {
  const state = records();
  state.agentTypes = kinds;
  const boxes: Box[] = (start.sandboxes ?? []).map(sandbox);
  const agents: Agent[] = [];
  const providers = start.providers ?? [provider("team key"), provider("spare key"), provider("claude key", "claude-api-key")];
  state.lists = { sandboxes: boxes, agents, providers, hosts: start.hosts ?? [edge] };
  const sent: Sent[] = [];
  const asked: string[] = [];
  const operations: Record<string, unknown>[] = [];
  let refusal = "";
  await serve(page, state);

  const identify = (box: Box) => ({ name: box.name, identifier: box.identifier });
  const members = (box: Box) =>
    agents.filter((agent) => agent.sandbox.identifier === box.identifier).map((agent) => ({ ...agent, state: "configured" }));
  const view = (box: Box) => ({ ...box, agents: members(box) });
  const add = (name: string, type: string, box: Box, more: Partial<Agent> = {}) => {
    const agent: Agent = { ...records().agent, name, identifier: slug(name), type, sandbox: identify(box), providers: [], default_provider: "", ...more } as unknown as Agent;
    agents.push(agent);
    return agent;
  };
  const held = (name: string, isDefault = false): Held => ({ name, type: providers.find((each) => each.name === name)?.type ?? "codex-api-key", default: isDefault });
  const holds = (agent: Agent, names: string[], preferred = names[0]) => {
    agent.providers = names.map((name) => held(name, name === preferred));
    agent.default_provider = preferred ?? "";
  };
  // Removing a provider leaves the agents that had it listing it as removed.
  const removeProvider = (name: string) => {
    providers.splice(providers.findIndex((each) => each.name === name), 1);
    for (const agent of agents) for (const each of agent.providers) if (each.name === name) each.removed = true;
  };
  const refuse = (type: string, name: string) => {
    const found = providers.find((each) => each.name === name);
    if (!found) return { status: 404, error: `provider "${name}" not found` };
    const accepted = kinds.find((kind) => kind.type === type)!.provider_types;
    if (!accepted.includes(found.type))
      return { status: 422, error: `provider "${name}" is of type ${found.type}, which a ${type} agent does not accept; accepted provider types: ${accepted.join(", ")}` };
  };

  await page.route(
    (url) => url.pathname.startsWith("/api/"),
    async (route: Route) => {
      const request = route.request();
      const url = new URL(request.url());
      const [, , kind, rawName, extra] = url.pathname.split("/");
      const name = decodeURIComponent(rawName ?? "");
      const method = request.method();
      asked.push(`${method} ${url.pathname.replace(/^(\/api\/(sandboxes|agents))\/[^/]+/, "$1/{id}")}`);
      const answer = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      const fail = (status: number, error: string) => answer({ error }, status);
      const body = method === "GET" ? {} : request.postDataJSON();
      if (method !== "GET") sent.push({ method, path: decodeURIComponent(url.pathname), body });
      const box = boxes.find((each) => each.identifier === name);
      const agent = agents.find((each) => each.identifier === name);

      if (kind === "sandboxes") {
        if (method === "POST" && !name) {
          if (boxes.some((each) => each.identifier === slug(body.name))) return fail(409, `a sandbox named "${body.name}" already exists`);
          boxes.push(sandbox(body.name));
          return answer({ sandbox: view(boxes.at(-1)!) }, 201);
        }
        if (name && !box) return fail(404, "sandbox not found");
        if (extra === "install") {
          if (refusal) return fail(409, refusal);
          const host = state.lists.hosts!.find((each) => each.name === body.host)!;
          box!.hosts = [{ name: host.name, display_name: host.display_name, state: "installing" }];
          operations.unshift({ id: `op-${operations.length + 1}`, host: host.name, type: "install", status: "running", entries: [{ text: "creating the sandbox's user", result: "running" }] });
          return answer({ operation: operations[0] }, 202);
        }
        if (extra === "logs") return answer({ operations });
        return box ? answer({ sandbox: view(box) }) : answer({ sandboxes: boxes.map(view) });
      }
      if (kind === "agents") {
        if (method === "POST") {
          const into = boxes.find((each) => each.identifier === body.sandbox);
          if (!into) return fail(404, "sandbox not found");
          if (agents.some((each) => each.identifier === slug(body.name))) return fail(409, `an agent named "${body.name}" or with the identifier "${slug(body.name)}" already exists`);
          if (agents.some((each) => each.sandbox.identifier === into.identifier && each.type === body.type))
            return fail(409, `sandbox "${into.name}" already has a ${kinds.find((each) => each.type === body.type)!.label} agent; a sandbox holds at most one agent of each type`);
          const names: string[] = body.providers ?? [];
          const refused = names.map((each) => refuse(body.type, each)).find(Boolean);
          if (refused) return fail(refused.status, refused.error);
          const made = add(body.name, body.type, into, { version: body.version, description: body.description });
          holds(made, names, body.default_provider || names[0]);
          return answer({ agent: made, needs_sync: [] }, 201);
        }
        if (name && !agent) return fail(404, "agent not found");
        if (method === "PATCH") {
          const adding: string[] = body.add_providers ?? [];
          const removing: string[] = body.remove_providers ?? [];
          for (const each of adding) {
            if (agent!.providers.some((one) => one.name === each)) return fail(409, `the agent already has provider "${each}"`);
            const refused = refuse(agent!.type, each);
            if (refused) return fail(refused.status, refused.error);
          }
          const missing = removing.find((each) => !agent!.providers.some((one) => one.name === each));
          if (missing) return fail(404, `the agent does not have provider "${missing}"`);
          const names = [...agent!.providers.map((each) => each.name).filter((each) => !removing.includes(each)), ...adding];
          holds(agent!, names, body.default_provider || names[0]);
          return answer({ agent, needs_sync: [] });
        }
        return agent ? answer({ agent }) : answer({ agents });
      }
      return route.fallback();
    },
  );

  const finishInstall = (failed = "") => {
    const host = boxes.find((each) => each.hosts.length)!.hosts[0];
    Object.assign(host, failed ? { state: "failed", reason: failed } : { state: "installed", installed_at: "2026-01-02T03:04:05Z" });
    Object.assign(operations[0], {
      status: failed ? "failed" : "succeeded",
      entries: [{ text: "creating the sandbox's user", result: failed ? "failed" : "succeeded", detail: failed || undefined }],
    });
  };
  return {
    state, boxes, agents, providers, sent, asked, operations, add, holds, removeProvider, finishInstall,
    refuseInstall: (reason: string) => (refusal = reason),
    writes: () => sent.map((each) => `${each.method} ${each.path}`),
  };
}

const main = (page: Page) => page.locator("main");
const named = (page: Page, name: string) => page.locator(`[data-i7n-name="${name}"]`);
const button = (page: Page, name: string) => main(page).getByRole("button", { name, exact: true });
const alert = (page: Page) => main(page).getByRole("alert");
const steps = (page: Page) => page.getByRole("navigation", { name: "Progress" }).locator(".ds-step-indicator-label");
const card = (page: Page) => named(page, "create-flow.card.step");
const press = (page: Page, name: string) => button(page, name).click();
const address = (path: string) => `${new URL(base).origin}${path}`;
const sandboxSteps = (...states: string[]) => ["Sandbox", "Agent", "Providers", "Host"].map((name, index) => `${name}${states[index]}`);
const done = " (Done)";
const now = " (Current)";
const rest = " (Remaining)";
const skipped = ", skipped (Done)";
const openSandboxFlow = (page: Page) => page.goto(`${base}/sandboxes/new/`);
const openAgentFlow = (page: Page, query = "") => page.goto(`${base}/agents/new/${query}`);
const installOn = async (page: Page, host = "edge") => {
  await press(page, "Install on a host");
  const picker = page.getByRole("dialog", { name: /^Install .* on a host$/ });
  await pickerChoices(picker).filter({ hasText: host }).click();
  await picker.getByRole("button", { name: "Install", exact: true }).click();
  return picker;
};
const clone = async (page: Page, source: string) => {
  await main(page).getByRole("radio", { name: "Clone an existing agent", exact: true }).click();
  await press(page, "Select agent");
  const picker = page.getByRole("dialog", { name: "Select agent to clone" });
  await pickerChoices(picker).filter({ hasText: source }).click();
  await picker.getByRole("button", { name: "Select", exact: true }).click();
};
const sourceDetails = (page: Page) => named(page, "create-flow.key-value-list.source");
// The requests that existed before the flows; nothing else is sent.
const existing = [
  "GET /api/auth/session", "GET /api/settings", "GET /api/agent-types", "GET /api/providers", "GET /api/hosts",
  "GET /api/sandboxes", "POST /api/sandboxes", "GET /api/sandboxes/{id}", "GET /api/sandboxes/{id}/logs", "POST /api/sandboxes/{id}/install",
  "GET /api/agents", "POST /api/agents", "GET /api/agents/{id}", "PATCH /api/agents/{id}",
];

test("a sandbox is created, given an agent and providers, and installed in four steps", async ({ page }) => {
  const kernel = await server(page);
  await openSandboxFlow(page);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Create sandbox");
  await expect(steps(page)).toHaveText(sandboxSteps(now, rest, rest, rest));
  await expect(page.getByText("How it works")).toHaveCount(0);
  // Nothing has been created: the left button leaves without saying otherwise.
  await expect(card(page).getByRole("button")).toHaveText(["Cancel", "Create sandbox and continue"]);
  await page.getByLabel("Name", { exact: true }).fill("build tools");
  await page.getByLabel(/^Description/).fill("for review");
  await page.getByLabel("Max install count", { exact: true }).fill("2");
  await press(page, "Create sandbox and continue");

  await expect(page).toHaveURL(address("/sandboxes/new/?step=agent&sandbox=build-tools"));
  await expect(steps(page)).toHaveText(sandboxSteps(done, now, rest, rest));
  await expect(main(page)).toContainText("Sandbox build tools (build-tools) exists. It has no agent yet.");
  await expect(main(page).getByRole("link", { name: "build tools", exact: true })).toHaveAttribute("href", "/sandboxes/build-tools/overview/");
  // With no agent anywhere there is nothing to clone.
  await expect(main(page).getByRole("radio", { name: "Clone an existing agent" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Agent type", exact: true }).locator("p")).toHaveText("Accepted provider types: Codex (API key), Codex (ChatGPT sign-in).");
  await createAgent(page, { name: "reviewer", description: "reads changes" });

  await expect(steps(page)).toHaveText(sandboxSteps(done, done, now, rest));
  await expect(main(page)).toContainText("Sandbox build tools (build-tools) exists. Its agent is reviewer.");
  await expect(card(page).getByRole("button", { name: /Skip/ })).toHaveCount(0);
  await expect(providerChoice(page, "claude key")).toHaveCount(0);
  await chooseProviders(page, ["team key", "spare key"], "spare key");
  await press(page, "Continue");

  await expect(steps(page)).toHaveText(sandboxSteps(done, done, done, now));
  await expect(main(page)).toContainText("sends one model request to check each agent");
  await expect(card(page).getByRole("button")).toHaveText(["Finish later", "Install on a host"]);
  await installOn(page);
  await expect(main(page)).toContainText("creating the sandbox's user");
  await expect(main(page)).toContainText("Installing. It continues if you leave this page.");
  await expect(button(page, "Install on a host")).toHaveCount(0);
  kernel.finishInstall();
  await expect(steps(page)).toHaveText(sandboxSteps(done, done, done, done));
  await expect(card(page).getByRole("button")).toHaveText(["Done — open the sandbox"]);
  await press(page, "Done — open the sandbox");
  await expect(page).toHaveURL(address("/sandboxes/build-tools/overview/"));
  await expect(named(page, "sandboxes.status.panel")).toHaveText("Complete");

  expect(kernel.writes()).toEqual(["POST /api/sandboxes", "POST /api/agents", "PATCH /api/agents/reviewer", "POST /api/sandboxes/build-tools/install"]);
  expect(kernel.sent.map((each) => each.body)).toEqual([
    { name: "build tools", description: "for review", labels: {}, max_install_count: 2 },
    { name: "reviewer", type: "codex", sandbox: "build-tools", version: "1.0.0", description: "reads changes" },
    { add_providers: ["team key", "spare key"], remove_providers: [], default_provider: "spare key" },
    { host: "h-edge" },
  ]);
  for (const request of kernel.asked) expect(existing).toContain(request);
});

test("an agent is created in three steps, and its last step saves before it leaves", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["build tools", "docs"] });
  await openAgentFlow(page);
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Create agent");
  const flow = (...states: string[]) => ["Sandbox", "Agent", "Providers"].map((name, index) => `${name}${states[index]}`);
  await expect(steps(page)).toHaveText(flow(now, rest, rest));
  await expect(page.getByText("How it works")).toHaveCount(0);
  await expect(card(page).getByRole("button")).toHaveText(["Cancel", "Continue"]);
  await expect(main(page).getByRole("link", { name: "Create sandbox", exact: true })).toHaveAttribute("href", "/sandboxes/new/");
  await expect(button(page, "Continue")).toBeDisabled();
  await page.locator("#agent-sandbox").selectOption("build-tools");
  await press(page, "Continue");
  await expect(steps(page)).toHaveText(flow(done, now, rest));
  expect(kernel.sent).toEqual([]);
  await expect(card(page)).toContainText("Sandbox: build tools");
  await expect(button(page, "Skip this step")).toHaveCount(0);
  await press(page, "Change");
  await expect(steps(page)).toHaveText(flow(now, rest, rest));
  await expect(page.locator("#agent-sandbox")).toHaveValue("build-tools");
  await page.locator("#agent-sandbox").selectOption("docs");
  await press(page, "Continue");
  await createAgent(page, { name: "writer", type: "Pi", version: "0.1.0" });
  await expect(page).toHaveURL(address("/agents/new/?step=providers&sandbox=docs&agent=writer"));
  await expect(steps(page)).toHaveText(flow(done, done, now));
  await expect(card(page).getByRole("button", { name: /^(Finish later|Open the sandbox to install it|Done — open the agent)$/ }))
    .toHaveText(["Finish later", "Open the sandbox to install it", "Done — open the agent"]);

  // "Finish later" saves nothing that is still unsaved.
  await chooseProviders(page, ["claude key"]);
  await press(page, "Finish later");
  await expect(page).toHaveURL(address("/agents/writer/"));
  expect(kernel.writes()).toEqual(["POST /api/agents"]);
  await openAgentFlow(page, "?step=providers&sandbox=docs&agent=writer");
  await chooseProviders(page, ["claude key"]);
  await press(page, "Done — open the agent");
  await expect(page).toHaveURL(address("/agents/writer/"));
  await openAgentFlow(page, "?step=providers&sandbox=docs&agent=writer");
  await expect(providerChoice(page, "claude key").getByRole("checkbox")).toBeChecked();
  await chooseProviders(page, ["team key"], "team key");
  await press(page, "Open the sandbox to install it");
  await expect(page).toHaveURL(address("/sandboxes/docs/overview/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([
    { name: "writer", type: "pi", sandbox: "docs", version: "0.1.0", description: "" },
    { add_providers: ["claude key"], remove_providers: [], default_provider: "claude key" },
    { add_providers: ["team key"], remove_providers: [], default_provider: "team key" },
  ]);
  // Leaving with nothing changed sends nothing.
  await openAgentFlow(page, "?step=providers&sandbox=docs&agent=writer");
  await press(page, "Done — open the agent");
  await expect(page).toHaveURL(address("/agents/writer/"));
  expect(kernel.sent).toHaveLength(3);
  for (const request of kernel.asked) expect(existing).toContain(request);
});

test("a sandbox's steps can be skipped, and say so", async ({ page }) => {
  const kernel = await server(page);
  await openSandboxFlow(page);
  await createSandbox(page, "bare");
  await press(page, "Skip this step");
  await expect(page).toHaveURL(/step=host/);
  await expect(steps(page)).toHaveText(sandboxSteps(done, skipped, skipped, now));
  await expect(main(page)).toContainText("This sandbox has no agent. It can be installed, but does nothing until it has one.");
  await installOn(page);
  kernel.finishInstall();
  await expect(steps(page)).toHaveText(sandboxSteps(done, skipped, skipped, done));
  expect(kernel.writes()).toEqual(["POST /api/sandboxes", "POST /api/sandboxes/bare/install"]);

  // With no provider chosen, "Continue" sends nothing and the step is skipped.
  await openSandboxFlow(page);
  await createSandbox(page, "quiet");
  await createAgent(page, { name: "mute" });
  await press(page, "Continue");
  await expect(steps(page)).toHaveText(sandboxSteps(done, done, skipped, now));
  await expect(main(page)).toContainText("mute has no provider, so the agent cannot use a model.");
  expect(kernel.writes().slice(2)).toEqual(["POST /api/sandboxes", "POST /api/agents"]);
  // The last step is left unfinished.
  await press(page, "Finish later");
  await expect(page).toHaveURL(address("/sandboxes/quiet/overview/"));
});

test("a sandbox flow stopped after any step is finished from the checklist", async ({ page }) => {
  const kernel = await server(page);
  const checklist = async (name: string, state: string, actions: string[]) => {
    await expect(page).toHaveURL(address(`/sandboxes/${name}/overview/`));
    await expect(named(page, "sandboxes.status.panel")).toHaveText(state);
    for (const action of actions) await expect(named(page, "sandboxes.checklist.configuration").getByRole("button", { name: action, exact: true })).toBeVisible();
    await expect(named(page, "sandboxes.checklist.configuration").getByRole("button")).toHaveCount(actions.length);
  };
  await openSandboxFlow(page);
  await createSandbox(page, "one");
  await press(page, "Finish later");
  await checklist("one", "Incomplete · 0 of 3", ["Add agent", "Add provider", "Install on host"]);
  await openSandboxFlow(page);
  await createSandbox(page, "two");
  await createAgent(page, { name: "two agent" });
  await chooseProviders(page, ["team key"]);
  await press(page, "Finish later");
  await checklist("two", "Incomplete · 1 of 3", ["Add provider", "Install on host"]);
  await openSandboxFlow(page);
  await createSandbox(page, "three");
  await createAgent(page, { name: "three agent" });
  await chooseProviders(page, ["team key"]);
  await press(page, "Continue");
  await press(page, "Finish later");
  await checklist("three", "Incomplete · 2 of 3", ["Install on host"]);
  await openSandboxFlow(page);
  await createSandbox(page, "four");
  await press(page, "Skip this step");
  await installOn(page);
  // Leaving does not stop the install.
  await press(page, "Finish later");
  await checklist("four", "Incomplete · 0 of 3", ["Add agent", "Add provider", "Install on host"]);
  kernel.finishInstall();
  await checklist("four", "Incomplete · 1 of 3", ["Add agent", "Add provider"]);
});

test("an agent flow stopped after any step keeps what was done, and the checklist offers the rest", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["build tools"] });
  await openAgentFlow(page);
  await press(page, "Cancel");
  await expect(page).toHaveURL(address("/agents/"));
  // "Add agent" on a sandbox's checklist starts at Agent, with Sandbox done.
  await page.goto(`${base}/sandboxes/build-tools/overview/`);
  await named(page, "sandboxes.checklist.configuration").getByRole("button", { name: "Add agent", exact: true }).click();
  await expect(page).toHaveURL(address("/agents/new/?sandbox=build-tools"));
  await expect(steps(page)).toHaveText(["Sandbox (Done)", "Agent (Current)", "Providers (Remaining)"]);
  await press(page, "Cancel");
  expect(kernel.sent).toEqual([]);
  await openAgentFlow(page, "?sandbox=build-tools");
  await createAgent(page, { name: "reviewer" });
  await press(page, "Finish later");
  await expect(page).toHaveURL(address("/agents/reviewer/"));
  await page.goto(`${base}/sandboxes/build-tools/overview/`);
  await expect(named(page, "sandboxes.status.panel")).toHaveText("Incomplete · 1 of 3");
  await named(page, "sandboxes.checklist.configuration").getByRole("button", { name: "Add provider", exact: true }).click();
  await expect(page).toHaveURL(address("/agents/reviewer/providers/"));
  expect(kernel.writes()).toEqual(["POST /api/agents"]);
});

test("a refusal in each step of the sandbox flow stays there, and trying again creates nothing twice", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["taken"] });
  kernel.add("taken name", "codex", kernel.boxes[0]);
  await openSandboxFlow(page);
  await page.getByLabel("Name", { exact: true }).fill("taken");
  await page.getByLabel(/^Description/).fill("typed");
  await press(page, "Create sandbox and continue");
  await expect(alert(page)).toHaveText('a sandbox named "taken" already exists');
  await expect(page.getByLabel(/^Description/)).toHaveValue("typed");
  await page.getByLabel("Name", { exact: true }).fill("fresh");
  await press(page, "Create sandbox and continue");
  await expect(page).toHaveURL(/step=agent&sandbox=fresh/);
  expect(kernel.boxes.map((each) => each.name)).toEqual(["taken", "fresh"]);

  // A duplicate name.
  await page.getByLabel("Name", { exact: true }).fill("taken name");
  await press(page, "Create agent and continue");
  await expect(alert(page)).toContainText("already exists");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("taken name");
  // A type the sandbox gained meanwhile.
  kernel.add("from elsewhere", "codex", kernel.boxes[1]);
  await page.getByLabel("Name", { exact: true }).fill("reviewer");
  await press(page, "Create agent and continue");
  await expect(alert(page)).toHaveText('sandbox "fresh" already has a Codex agent; a sandbox holds at most one agent of each type');
  await expect(agentType(page, "Codex")).toBeDisabled();
  await expect(main(page)).toContainText("already in this sandbox: from elsewhere");
  await expect(main(page)).toContainText("Its agent is from elsewhere.");
  await expect(button(page, "Create agent and continue")).toBeDisabled();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("reviewer");
  await createAgent(page, { name: "reviewer", type: "Pi" });
  expect(kernel.agents.map((each) => each.name)).toEqual(["taken name", "from elsewhere", "reviewer"]);

  // A provider deleted meanwhile.
  await chooseProviders(page, ["team key", "spare key"]);
  kernel.removeProvider("spare key");
  await press(page, "Continue");
  await expect(alert(page)).toHaveText('provider "spare key" not found');
  await expect(page).toHaveURL(/step=providers/);
  await expect(providerChoice(page, "spare key")).toHaveCount(0);
  await expect(providerChoice(page, "team key").getByRole("checkbox")).toBeChecked();
  // A provider changed meanwhile.
  await chooseProviders(page, ["claude key"]);
  kernel.providers.find((each) => each.name === "claude key")!.type = "openrouter-api-key";
  await press(page, "Continue");
  await expect(alert(page)).toContainText('provider "claude key" is of type openrouter-api-key, which a pi agent does not accept; accepted provider types:');
  await expect(providerChoice(page, "claude key")).toHaveCount(0);
  await press(page, "Continue");
  await expect(page).toHaveURL(/step=host/);
  expect(kernel.agents.at(-1)!.providers.map((each) => each.name)).toEqual(["team key"]);

  // A refused install, then a failed one.
  kernel.refuseInstall("another operation is running on this sandbox");
  const picker = await installOn(page);
  await expect(picker.getByRole("alert")).toHaveText("another operation is running on this sandbox");
  await picker.getByRole("button", { name: "Cancel" }).click();
  await expect(alert(page)).toHaveText("another operation is running on this sandbox");
  expect(kernel.boxes[1].hosts).toEqual([]);
  kernel.refuseInstall("");
  await installOn(page);
  await expect(main(page)).toContainText("Installing.");
  kernel.finishInstall("could not create the user");
  await expect(alert(page)).toHaveText("The install failed: could not create the user");
  await expect(main(page).locator('[data-result="failed"]')).toContainText("creating the sandbox's user");
  await press(page, "Install again");
  await expect(main(page)).toContainText("Installing.");
  kernel.finishInstall();
  await expect(button(page, "Done — open the sandbox")).toBeVisible();
  expect(kernel.boxes[1].hosts).toHaveLength(1);
  expect(kernel.sent.filter((each) => each.path.endsWith("/install")).map((each) => each.body)).toEqual([{ host: "h-edge" }, { host: "h-edge" }, { host: "h-edge" }]);
});

test("a refusal in each step of the agent flow stays there, and trying again creates nothing twice", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["build tools", "gone soon"] });
  kernel.add("taken name", "codex", kernel.boxes[0]);
  await openAgentFlow(page);
  // The sandbox chosen is deleted before the agent is made.
  await page.locator("#agent-sandbox").selectOption("gone-soon");
  await press(page, "Continue");
  await page.getByLabel("Name", { exact: true }).fill("writer");
  const [deleted] = kernel.boxes.splice(1, 1);
  await press(page, "Create agent and continue");
  await expect(alert(page)).toContainText("Sandbox not found. It may have been deleted.");
  await expect(main(page).getByRole("link", { name: "Start again" })).toHaveAttribute("href", "/agents/new/");
  kernel.boxes.push(deleted);

  await openAgentFlow(page, "?sandbox=build-tools");
  await agentType(page, "Pi").check();
  await page.getByLabel("Name", { exact: true }).fill("taken name");
  await press(page, "Create agent and continue");
  await expect(alert(page)).toContainText("already exists");
  kernel.add("from elsewhere", "pi", kernel.boxes[0]);
  await page.getByLabel("Name", { exact: true }).fill("writer");
  await press(page, "Create agent and continue");
  await expect(alert(page)).toContainText("already has a Pi agent");
  await expect(agentType(page, "Pi")).toBeDisabled();
  await createAgent(page, { name: "writer", type: "Claude Code" });
  expect(kernel.agents.map((each) => each.name)).toEqual(["taken name", "from elsewhere", "writer"]);

  await chooseProviders(page, ["claude key"]);
  // Added by another client: the refusal names it, and it is shown as held.
  kernel.holds(kernel.agents[2], ["claude key"]);
  await press(page, "Done — open the agent");
  await expect(alert(page)).toHaveText('the agent already has provider "claude key"');
  await expect(providerChoice(page, "claude key").getByRole("checkbox")).toBeChecked();
  await press(page, "Done — open the agent");
  await expect(page).toHaveURL(address("/agents/writer/"));
  expect(kernel.writes().filter((each) => each.startsWith("PATCH"))).toHaveLength(1);
});

test("a reload continues at the same step with the same sandbox and agent", async ({ page }) => {
  const kernel = await server(page);
  const reload = async (expected: string[]) => {
    const url = page.url();
    const writes = kernel.sent.length;
    await page.reload();
    await expect(steps(page)).toHaveText(expected);
    expect(page.url()).toBe(url);
    expect(kernel.sent).toHaveLength(writes);
  };
  await openSandboxFlow(page);
  await reload(sandboxSteps(now, rest, rest, rest));
  await createSandbox(page, "kept");
  await reload(sandboxSteps(done, now, rest, rest));
  await expect(main(page)).toContainText("Sandbox kept (kept) exists. It has no agent yet.");
  await createAgent(page, { name: "kept agent" });
  await reload(sandboxSteps(done, done, now, rest));
  await expect(main(page)).toContainText("Providers for the agent kept agent.");
  await press(page, "Continue");
  await expect(page).toHaveURL(/step=host/);
  await reload(sandboxSteps(done, done, skipped, now));
  await installOn(page);
  await expect(page).toHaveURL(/host=h-edge/);
  await reload(sandboxSteps(done, done, skipped, now));
  await expect(main(page)).toContainText("creating the sandbox's user");
  kernel.finishInstall("no space");
  await reload(sandboxSteps(done, done, skipped, now));
  await expect(button(page, "Install again")).toBeVisible();

  const flow = (...states: string[]) => ["Sandbox", "Agent", "Providers"].map((name, index) => `${name}${states[index]}`);
  await openAgentFlow(page);
  await reload(flow(now, rest, rest));
  await page.locator("#agent-sandbox").selectOption("kept");
  await press(page, "Continue");
  await reload(flow(done, now, rest));
  await createAgent(page, { name: "second", type: "Pi" });
  await reload(flow(done, done, now));
  await expect(main(page)).toContainText("Providers for the agent second.");
});

test("an address naming an unknown sandbox or agent says so and offers to start again", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["build tools", "docs"] });
  kernel.add("reviewer", "codex", kernel.boxes[0]);
  for (const [path, what, start] of [
    ["/sandboxes/new/?step=agent&sandbox=nowhere", "Sandbox", "/sandboxes/new/"],
    ["/sandboxes/new/?step=host&sandbox=nowhere", "Sandbox", "/sandboxes/new/"],
    ["/sandboxes/new/?step=providers&sandbox=build-tools&agent=nobody", "Agent", "/sandboxes/new/"],
    ["/sandboxes/new/?step=providers&sandbox=docs&agent=reviewer", "Agent", "/sandboxes/new/"],
    ["/agents/new/?sandbox=nowhere", "Sandbox", "/agents/new/"],
    ["/agents/new/?step=providers&sandbox=build-tools&agent=nobody", "Agent", "/agents/new/"],
    ["/agents/new/?step=providers&sandbox=docs&agent=reviewer", "Agent", "/agents/new/"],
  ]) {
    await test.step(path, async () => {
      await page.goto(`${base}${path}`);
      await expect(alert(page)).toHaveText(`${what} not found. It may have been deleted.`);
      await main(page).getByRole("link", { name: "Start again", exact: true }).click();
      await expect(page).toHaveURL(address(start));
    });
  }
  expect(kernel.sent).toEqual([]);
});

test("a clone takes the source's type, version, description and providers, and leaves the source as it was", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["origin"], providers: [provider("first key"), provider("second key"), provider("third key")] });
  const source = kernel.add("original", "codex", kernel.boxes[0], { version: "0.0.1", description: "old and reliable" });
  kernel.holds(source, ["first key", "second key", "third key"], "second key");
  const before = structuredClone(source);

  await openSandboxFlow(page);
  await createSandbox(page, "copy home");
  await page.getByLabel("Name", { exact: true }).fill("leftover");
  await page.getByLabel("Name", { exact: true }).fill("");
  await clone(page, "original");
  await expect(main(page)).toContainText("An agent belongs to one sandbox, so this makes a copy here. The original is not changed.");
  await expect(sourceDetails(page)).toContainText("original in origin");
  for (const value of ["Codex", "0.0.1", "old and reliable", "first key, second key (default), third key"]) await expect(sourceDetails(page)).toContainText(value);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("");
  await expect(button(page, "Clone agent and continue")).toBeDisabled();
  await page.getByLabel("Name", { exact: true }).fill("copy");
  await press(page, "Clone agent and continue");
  await expect(page).toHaveURL(/step=providers/);
  for (const name of ["first key", "second key", "third key"]) await expect(providerChoice(page, name).getByRole("checkbox")).toBeChecked();
  await expect(providerChoice(page, "second key")).toContainText("Default");
  await press(page, "Continue");
  await expect(page).toHaveURL(/step=host/);
  expect(kernel.writes()).toEqual(["POST /api/sandboxes", "POST /api/agents"]);
  expect(kernel.sent[1].body).toEqual({
    name: "copy", type: "codex", sandbox: "copy-home", version: "0.0.1", description: "old and reliable",
    providers: ["first key", "second key", "third key"], default_provider: "second key",
  });
  expect(source).toEqual(before);

  // The default has been deleted: it is left out, the step says so, and the
  // first that remains is the default.
  kernel.removeProvider("second key");
  const removed = structuredClone(source);
  await openAgentFlow(page);
  await page.locator("#agent-sandbox").selectOption("copy-home");
  await press(page, "Continue");
  await clone(page, "original");
  // The sandbox has a Codex agent already.
  await expect(main(page)).toContainText("This sandbox already has a Codex agent: copy.");
  await expect(button(page, "Clone agent and continue")).toBeDisabled();
  await openSandboxFlow(page);
  await createSandbox(page, "third");
  await clone(page, "original");
  await expect(main(page)).toContainText("Left out because it was deleted: second key. The default is now first key.");
  await expect(sourceDetails(page)).toContainText("first key (default), third key");
  await page.getByLabel("Name", { exact: true }).fill("thinner");
  await press(page, "Clone agent and continue");
  await expect(providerChoice(page, "first key")).toContainText("Default");
  await expect(providerChoice(page, "second key")).toHaveCount(0);
  expect(kernel.sent.at(-1)!.body).toMatchObject({ providers: ["first key", "third key"], default_provider: "first key" });

  // Deleted between choosing the source and cloning: refused, shown, retried.
  await openSandboxFlow(page);
  await createSandbox(page, "fourth");
  await clone(page, "original");
  await page.getByLabel("Name", { exact: true }).fill("late");
  kernel.removeProvider("third key");
  await press(page, "Clone agent and continue");
  await expect(alert(page)).toHaveText('provider "third key" not found');
  await expect(main(page)).toContainText("Left out because they were deleted: second key and third key.");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("late");
  await press(page, "Clone agent and continue");
  await expect(page).toHaveURL(/step=providers/);
  expect(kernel.agents.filter((each) => each.name === "late")).toHaveLength(1);
  expect({ ...source, providers: source.providers.map((each) => each.name) }).toEqual({ ...removed, providers: removed.providers.map((each) => each.name) });
});

test("the Providers and Host steps say what is missing", async ({ page }) => {
  const kernel = await server(page, { providers: [], hosts: [] });
  await openSandboxFlow(page);
  await createSandbox(page, "empty handed");
  await createAgent(page, { name: "alone" });
  await expect(main(page)).toContainText("No providers exist. An agent needs one to use a model. Accepted provider types: Codex (API key), Codex (ChatGPT sign-in).");
  await expect(main(page).getByRole("link", { name: "Add provider", exact: true })).toHaveAttribute("href", "/providers/new/");
  kernel.providers.push(provider("claude key", "claude-api-key"));
  await page.reload();
  await expect(main(page)).toContainText("No provider of a type Codex accepts exists. An agent needs one to use a model.");
  await press(page, "Continue");
  await expect(main(page)).toContainText("There are no hosts yet. Go to Hosts");
  await expect(main(page).getByRole("link", { name: "Go to Hosts" })).toHaveAttribute("href", "/hosts/");
  await expect(button(page, "Install on a host")).toBeDisabled();
  // A host that becomes ready is offered without a reload.
  kernel.state.lists.hosts!.push({ ...edge, readiness: "unready" });
  await expect(main(page)).toContainText("No host is ready. Go to Hosts");
  kernel.state.lists.hosts![0].readiness = "ready";
  await expect(button(page, "Install on a host")).toBeEnabled();
});

test("a sandbox with every type of agent cannot be chosen, and says why", async ({ page }) => {
  const kernel = await server(page, { sandboxes: ["full", "open"] });
  for (const kind of kinds) kernel.add(`${kind.type} here`, kind.type, kernel.boxes[0]);
  await openAgentFlow(page);
  const option = page.locator('#agent-sandbox option[value="full"]');
  await expect(option).toHaveText("full (already has a Codex, a Pi and a Claude Code agent)");
  await expect(option).toBeDisabled();
  // Named in the address, it is shown full.
  await openAgentFlow(page, "?sandbox=full");
  await expect(main(page)).toContainText("This sandbox already has a Codex, a Pi and a Claude Code agent.");
  for (const kind of kinds) await expect(agentType(page, kind.label)).toBeDisabled();
  await expect(button(page, "Create agent and continue")).toBeDisabled();
});

const odd = "\u202e";
test("format characters in names are shown escaped in both flows", async ({ page }) => {
  const kernel = await server(page, {
    sandboxes: [`ori${odd}gin`],
    providers: [provider(`ke${odd}y`)],
    hosts: [{ ...edge, display_name: `ed${odd}ge` }],
  });
  const source = kernel.add(`so${odd}urce`, "codex", kernel.boxes[0]);
  kernel.holds(source, [`ke${odd}y`]);
  const plain = async () => expect(await main(page).innerText()).not.toContain(odd);
  await openAgentFlow(page);
  await expect(page.locator("#agent-sandbox")).toContainText("ori\\u202egin");
  await openSandboxFlow(page);
  await createSandbox(page, `ne${odd}w`);
  await expect(main(page)).toContainText("Sandbox ne\\u202ew");
  await clone(page, "so\\u202eurce");
  await expect(sourceDetails(page)).toContainText("so\\u202eurce in ori\\u202egin");
  await expect(sourceDetails(page)).toContainText("ke\\u202ey (default)");
  await plain();
  await page.getByLabel("Name", { exact: true }).fill(`co${odd}py`);
  await press(page, "Clone agent and continue");
  await expect(main(page)).toContainText("Providers for the agent co\\u202epy.");
  await expect(providerChoice(page, "ke\\u202ey")).toBeVisible();
  await plain();
  await press(page, "Continue");
  await installOn(page, "ed\\u202ege");
  await expect(main(page)).toContainText("on ed\\u202ege");
  await plain();
});

test("the steps fit a wide and a narrow window in both themes", async ({ page }) => {
  test.setTimeout(90_000);
  const long = "long".repeat(14);
  const kernel = await server(page, { sandboxes: [`box ${long}`], providers: [provider(`key ${long}`)] });
  const source = kernel.add(`agent ${long}`, "codex", kernel.boxes[0]);
  const box = kernel.boxes[0].identifier;
  const pages = [
    "/sandboxes/new/",
    `/sandboxes/new/?step=agent&sandbox=${box}`,
    `/sandboxes/new/?step=providers&sandbox=${box}&agent=${source.identifier}`,
    `/sandboxes/new/?step=host&sandbox=${box}`,
    "/agents/new/",
    `/agents/new/?sandbox=${box}`,
    `/agents/new/?step=providers&sandbox=${box}&agent=${source.identifier}`,
  ];
  for (const theme of ["light", "dark"])
    for (const [width, height] of [[1440, 960], [390, 844]]) {
      await page.setViewportSize({ width, height });
      for (const [index, path] of pages.entries()) {
        await test.step(`${theme} ${width} ${path}`, async () => {
          await page.goto(`${base}${path}`);
          await page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
          await expect(card(page).getByRole("button").last()).toBeVisible();
          await expect(page.getByText("Loading")).toHaveCount(0);
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
          const indicator = (await page.getByRole("navigation", { name: "Progress" }).boundingBox())!;
          const panel = (await card(page).boundingBox())!;
          expect(panel.y).toBeGreaterThanOrEqual(indicator.y + indicator.height);
          for (const each of await card(page).getByRole("button").all()) {
            const bounds = (await each.boundingBox())!;
            expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x + panel.width);
          }
          await page.screenshot({ path: test.info().outputPath(`1211-${index}-${theme}-${width}.png`), fullPage: true });
        });
      }
    }
});

// #1212: Clone in the Agents list opens the create agent flow filled in from the
// source. The same path against a real server is in agents.browser.spec.ts
// (@gui-1212).
const flowSteps = (...states: string[]) => ["Sandbox", "Agent", "Providers"].map((name, index) => `${name}${states[index]}`);
const openClone = (page: Page, source = "original") => page.goto(`${base}/agents/new/?clone=${source}`);
const nameField = (page: Page) => page.getByLabel("Name", { exact: true });
const versionField = (page: Page) => page.getByLabel("Version", { exact: true });
const descriptionField = (page: Page) => page.getByLabel(/^Description/);
const checkbox = (page: Page, name: string) => providerChoice(page, name).getByRole("checkbox");
const chooseSandbox = async (page: Page, sandbox: string) => {
  await page.locator("#agent-sandbox").selectOption(sandbox);
  await press(page, "Continue");
  await expect(steps(page)).toHaveText(flowSteps(done, now, rest));
};
const toProviders = async (page: Page, sandbox: string, name: string) => {
  await chooseSandbox(page, sandbox);
  await nameField(page).fill(name);
  await press(page, "Continue");
  await expect(steps(page)).toHaveText(flowSteps(done, done, now));
};
const cloneIt = (page: Page) => press(page, "Clone agent and open it");
const notes = (page: Page) => card(page).getByRole("status");

// A Codex agent with three providers, and a second sandbox for its clone.
async function cloning(page: Page, more: { sandboxes?: string[] } = {}) {
  const kernel = await server(page, {
    sandboxes: ["origin", "copy home", ...(more.sandboxes ?? [])],
    providers: [provider("sign in", "codex-chatgpt"), provider("first key"), provider("second key"), provider("claude key", "claude-api-key")],
  });
  const source = kernel.add("original", "codex", kernel.boxes[0], { version: "0.0.1", description: "old and reliable" });
  kernel.holds(source, ["sign in", "first key", "second key"], "first key");
  return { ...kernel, source };
}
const asCloned = {
  type: "codex", sandbox: "copy-home", version: "0.0.1", description: "old and reliable",
  providers: ["sign in", "first key", "second key"], default_provider: "first key",
};

test("the Agents list offers Edit, Clone and Delete, and Clone does not open the row", async ({ page }) => {
  const kernel = await cloning(page);
  await page.goto(`${base}/agents/`);
  const actions = named(page, "agents.list.table").getByRole("row").filter({ hasText: "original" }).locator("[data-i7n-component='row-action']");
  await expect(actions).toHaveCount(3);
  for (const [index, label] of ["Edit original", "Clone original", "Delete original"].entries())
    await expect(actions.nth(index)).toHaveAccessibleName(label);
  await actions.nth(1).click();
  await expect(page).toHaveURL(address("/agents/new/?clone=original"));
  await expect(page.locator(".ds-app-topbar-subtitle")).toHaveText("Create agent");
  await expect(steps(page)).toHaveText(flowSteps(now, rest, rest));
  expect(kernel.sent).toEqual([]);
});

test("a clone is filled in from the source, and only its last button creates it", async ({ page }) => {
  const kernel = await cloning(page);
  const before = structuredClone(kernel.source);
  await openClone(page);
  await expect(page.locator("#agent-sandbox")).toHaveValue("");
  await expect(card(page).getByRole("button")).toHaveText(["Cancel", "Continue"]);
  await expect(button(page, "Continue")).toBeDisabled();
  await chooseSandbox(page, "copy-home");

  await expect(card(page)).toContainText("Sandbox: copy home");
  await expect(card(page)).toContainText("Cloned from the agent original in sandbox origin. The original is not changed.");
  await expect(main(page).getByRole("radio", { name: "Clone an existing agent" })).toHaveCount(0);
  await expect(nameField(page)).toHaveValue("");
  await expect(agentType(page, "Codex")).toBeChecked();
  await expect(versionField(page)).toHaveValue("0.0.1");
  await expect(descriptionField(page)).toHaveValue("old and reliable");
  await expect(notes(page)).toHaveCount(0);
  await expect(card(page).getByRole("button", { name: /^(Cancel|Back|Continue)$/ })).toHaveText(["Cancel", "Back", "Continue"]);
  await expect(button(page, "Continue")).toBeDisabled();
  await nameField(page).fill("copy");
  await press(page, "Continue");

  await expect(steps(page)).toHaveText(flowSteps(done, done, now));
  await expect(card(page)).toContainText("Agent: copy, Codex, in sandbox copy home");
  for (const name of asCloned.providers) await expect(checkbox(page, name)).toBeChecked();
  await expect(providerChoice(page, "first key")).toContainText("Default");
  await expect(providerChoice(page, "claude key")).toHaveCount(0);
  await expect(card(page).getByRole("button", { name: /^(Cancel|Back|Clone agent and open it)$/ })).toHaveText(["Cancel", "Back", "Clone agent and open it"]);

  // Back to each earlier step and forward again keeps what was entered.
  await checkbox(page, "sign in").uncheck();
  await press(page, "Set second key as default");
  await press(page, "Back");
  await expect(nameField(page)).toHaveValue("copy");
  await nameField(page).fill("changed copy");
  await versionField(page).fill("0.0.2");
  await descriptionField(page).fill("changed");
  await press(page, "Back");
  await expect(page.locator("#agent-sandbox")).toHaveValue("copy-home");
  await press(page, "Continue");
  await expect(nameField(page)).toHaveValue("changed copy");
  await expect(versionField(page)).toHaveValue("0.0.2");
  await expect(descriptionField(page)).toHaveValue("changed");
  await press(page, "Continue");
  await expect(checkbox(page, "sign in")).not.toBeChecked();
  await expect(providerChoice(page, "second key")).toContainText("Default");
  await expect(page).toHaveURL(address("/agents/new/?clone=original"));
  expect(kernel.sent).toEqual([]);

  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/changed-copy/"));
  expect(kernel.writes()).toEqual(["POST /api/agents"]);
  expect(kernel.sent[0].body).toEqual({
    name: "changed copy", type: "codex", sandbox: "copy-home", version: "0.0.2", description: "changed",
    providers: ["first key", "second key"], default_provider: "second key",
  });
  expect(kernel.source).toEqual(before);
  for (const request of kernel.asked) expect(existing).toContain(request);
});

test("a clone left as it was filled in takes the source's values", async ({ page }) => {
  const kernel = await cloning(page);
  await openClone(page);
  await toProviders(page, "copy-home", "copy");
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/copy/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([{ name: "copy", ...asCloned }]);
});

test("cancelling a clone at any step creates nothing", async ({ page }) => {
  const kernel = await cloning(page);
  for (const reached of [0, 1, 2]) {
    await openClone(page);
    if (reached > 0) await chooseSandbox(page, "copy-home");
    if (reached > 1) {
      await nameField(page).fill("copy");
      await press(page, "Continue");
      await expect(checkbox(page, "first key")).toBeChecked();
    }
    await press(page, "Cancel");
    await expect(page).toHaveURL(address("/agents/"));
  }
  expect(kernel.sent).toEqual([]);
});

test("a reload starts the clone again at the first step, filled in from the source", async ({ page }) => {
  const kernel = await cloning(page);
  await openClone(page);
  await toProviders(page, "copy-home", "copy");
  await press(page, "Back");
  await versionField(page).fill("9.9.9");
  await press(page, "Continue");
  await page.reload();
  await expect(steps(page)).toHaveText(flowSteps(now, rest, rest));
  await expect(page).toHaveURL(address("/agents/new/?clone=original"));
  await expect(page.locator("#agent-sandbox")).toHaveValue("");
  await chooseSandbox(page, "copy-home");
  await expect(nameField(page)).toHaveValue("");
  await expect(versionField(page)).toHaveValue("0.0.1");
  expect(kernel.sent).toEqual([]);
});

test("another type brings its own version and keeps the providers it accepts, and the source's type brings them back", async ({ page }) => {
  const kernel = await cloning(page);
  kernel.holds(kernel.source, ["sign in", "first key"], "sign in");
  await openClone(page);
  await chooseSandbox(page, "copy-home");
  await nameField(page).fill("copy");
  await descriptionField(page).fill("kept");

  await agentType(page, "Pi").check();
  await expect(versionField(page)).toHaveValue("2.0.0");
  await expect(notes(page)).toHaveText("Left out because a Pi agent does not accept it: sign in. The default is now first key.");
  await agentType(page, "Claude Code").check();
  await expect(versionField(page)).toHaveValue("3.0.0");
  await expect(notes(page)).toHaveText("Left out because a Claude Code agent does not accept them: sign in and first key.");
  await expect(nameField(page)).toHaveValue("copy");
  await expect(descriptionField(page)).toHaveValue("kept");
  await press(page, "Continue");
  await expect(providerChoice(page, "claude key")).toBeVisible();
  await expect(card(page).getByRole("checkbox", { checked: true })).toHaveCount(0);
  await press(page, "Back");

  await agentType(page, "Codex").check();
  await expect(versionField(page)).toHaveValue("0.0.1");
  await expect(notes(page)).toHaveCount(0);
  await expect(nameField(page)).toHaveValue("copy");
  await press(page, "Continue");
  await expect(checkbox(page, "sign in")).toBeChecked();
  await expect(checkbox(page, "first key")).toBeChecked();
  await expect(providerChoice(page, "sign in")).toContainText("Default");

  // Created as the other type: what it does not accept is not sent.
  await press(page, "Back");
  await agentType(page, "Pi").check();
  await press(page, "Continue");
  await expect(notes(page)).toHaveText("Left out because a Pi agent does not accept it: sign in. The default is now first key.");
  await expect(providerChoice(page, "sign in")).toHaveCount(0);
  await expect(providerChoice(page, "first key")).toContainText("Default");
  await checkbox(page, "claude key").check();
  expect(kernel.sent).toEqual([]);
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/copy/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([
    { name: "copy", type: "pi", sandbox: "copy-home", version: "2.0.0", description: "kept", providers: ["first key", "claude key"], default_provider: "first key" },
  ]);
});

test("a clone can be created with no provider", async ({ page }) => {
  const kernel = await cloning(page);
  await openClone(page);
  await toProviders(page, "copy-home", "bare");
  for (const name of asCloned.providers) await checkbox(page, name).uncheck();
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/bare/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([{ name: "bare", ...asCloned, providers: [], default_provider: "" }]);
});

test("a type the chosen sandbox already has is shown taken, and another is left to the operator", async ({ page }) => {
  const kernel = await cloning(page, { sandboxes: ["full"] });
  for (const kind of kinds) kernel.add(`${kind.type} here`, kind.type, kernel.boxes[2]);
  await openClone(page);
  await expect(page.locator('#agent-sandbox option[value="full"]')).toBeDisabled();
  await expect(page.locator('#agent-sandbox option[value="origin"]')).toBeEnabled();
  await chooseSandbox(page, "origin");
  await nameField(page).fill("copy");
  await expect(agentType(page, "Codex")).toBeDisabled();
  await expect(card(page)).toContainText("already in this sandbox: original");
  for (const label of ["Pi", "Claude Code"]) await expect(agentType(page, label)).not.toBeChecked();
  await expect(button(page, "Continue")).toBeDisabled();
  await agentType(page, "Pi").check();
  await expect(button(page, "Continue")).toBeEnabled();
  expect(kernel.sent).toEqual([]);
});

test("a deleted provider is left out and said so, and a deleted default passes to the first left", async ({ page }) => {
  const kernel = await cloning(page);
  kernel.removeProvider("first key");
  const said = "Left out because it was deleted: first key. The default is now sign in.";
  await openClone(page);
  await chooseSandbox(page, "copy-home");
  await expect(notes(page)).toHaveText(said);
  await nameField(page).fill("copy");
  await press(page, "Continue");
  await expect(notes(page)).toHaveText(said);
  await expect(providerChoice(page, "first key")).toHaveCount(0);
  await expect(providerChoice(page, "sign in")).toContainText("Default");
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/copy/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([{ name: "copy", ...asCloned, providers: ["sign in", "second key"], default_provider: "sign in" }]);
});

test("an unknown source says so and offers to start again", async ({ page }) => {
  const kernel = await cloning(page);
  await openClone(page, "nobody");
  await expect(alert(page)).toHaveText("Agent not found. It may have been deleted.");
  await main(page).getByRole("link", { name: "Start again", exact: true }).click();
  await expect(page).toHaveURL(address("/agents/new/"));
  await expect(steps(page)).toHaveText(flowSteps(now, rest, rest));
  expect(kernel.sent).toEqual([]);
});

test("a source deleted meanwhile does not stop the clone, and a reload says it is gone", async ({ page }) => {
  const kernel = await cloning(page);
  await openClone(page);
  await chooseSandbox(page, "copy-home");
  kernel.agents.splice(0, 1);
  await nameField(page).fill("survivor");
  await press(page, "Continue");
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/survivor/"));
  expect(kernel.sent.map((each) => each.body)).toEqual([{ name: "survivor", ...asCloned }]);
  await openClone(page);
  await expect(alert(page)).toHaveText("Agent not found. It may have been deleted.");
});

test("a refused clone stays on its last step with everything entered, and a retry creates one agent", async ({ page }) => {
  const kernel = await cloning(page, { sandboxes: ["spare"] });
  await openClone(page);
  // The name is another agent's.
  await toProviders(page, "copy-home", "original");
  await checkbox(page, "sign in").uncheck();
  await cloneIt(page);
  await expect(alert(page)).toContainText("already exists");
  await expect(steps(page)).toHaveText(flowSteps(done, done, now));
  await expect(checkbox(page, "sign in")).not.toBeChecked();
  await press(page, "Back");
  await expect(nameField(page)).toHaveValue("original");
  await nameField(page).fill("copy");
  await press(page, "Continue");

  // The sandbox gains an agent of the type.
  const other = kernel.add("from elsewhere", "codex", kernel.boxes[1]);
  await cloneIt(page);
  await expect(alert(page)).toHaveText('sandbox "copy home" already has a Codex agent; a sandbox holds at most one agent of each type');
  await press(page, "Back");
  await expect(card(page)).toContainText("already in this sandbox: from elsewhere");
  await expect(button(page, "Continue")).toBeDisabled();
  await expect(nameField(page)).toHaveValue("copy");
  kernel.agents.splice(kernel.agents.indexOf(other), 1);
  await press(page, "Back");
  await press(page, "Continue");
  await press(page, "Continue");

  // The sandbox is deleted.
  const [gone] = kernel.boxes.splice(1, 1);
  await cloneIt(page);
  await expect(alert(page)).toHaveText("sandbox not found");
  await press(page, "Back");
  await expect(alert(page)).toHaveText("Sandbox not found. It may have been deleted.");
  await press(page, "Back");
  await toProviders(page, "spare", "copy");
  await expect(checkbox(page, "sign in")).not.toBeChecked();
  kernel.boxes.push(gone);

  // A chosen provider is deleted.
  kernel.removeProvider("second key");
  await cloneIt(page);
  await expect(alert(page)).toHaveText('provider "second key" not found');
  await expect(notes(page)).toHaveText("Left out because it was deleted: second key.");
  await expect(providerChoice(page, "second key")).toHaveCount(0);
  expect(kernel.agents.map((each) => each.name)).toEqual(["original"]);
  await cloneIt(page);
  await expect(page).toHaveURL(address("/agents/copy/"));
  expect(kernel.agents.map((each) => each.name)).toEqual(["original", "copy"]);
  expect(kernel.sent).toHaveLength(5);
  expect(kernel.sent.at(-1)!.body).toEqual({ name: "copy", ...asCloned, sandbox: "spare", providers: ["first key"] });
});

test("format characters in names are shown escaped in the Clone action and its flow", async ({ page }) => {
  const kernel = await server(page, { sandboxes: [`ori${odd}gin`], providers: [provider(`ke${odd}y`), provider(`cla${odd}ude`, "claude-api-key")] });
  const source = kernel.add(`so${odd}urce`, "codex", kernel.boxes[0]);
  kernel.holds(source, [`ke${odd}y`]);
  const plain = async () => expect(await main(page).innerText()).not.toContain(odd);
  await page.goto(`${base}/agents/`);
  await page.getByRole("button", { name: "Clone so\\u202eurce", exact: true }).click();
  await expect(page.locator("#agent-sandbox")).toContainText("ori\\u202egin");
  await chooseSandbox(page, source.sandbox.identifier);
  await expect(card(page)).toContainText("Cloned from the agent so\\u202eurce in sandbox ori\\u202egin.");
  await expect(card(page)).toContainText("already in this sandbox: so\\u202eurce");
  await plain();
  await agentType(page, "Claude Code").check();
  await expect(notes(page)).toContainText("does not accept it: ke\\u202ey.");
  await nameField(page).fill(`co${odd}py`);
  await press(page, "Continue");
  await expect(card(page)).toContainText("Agent: co\\u202epy, Claude Code, in sandbox ori\\u202egin");
  await expect(providerChoice(page, "cla\\u202eude")).toBeVisible();
  await plain();
});

test("the clone steps fit a wide and a narrow window in both themes", async ({ page }) => {
  test.setTimeout(90_000);
  const long = "long".repeat(14);
  const kernel = await server(page, { sandboxes: [`box ${long}`, "open"], providers: [provider(`key ${long}`)] });
  const source = kernel.add(`agent ${long}`, "codex", kernel.boxes[0]);
  kernel.holds(source, [`key ${long}`]);
  for (const theme of ["light", "dark"])
    for (const [width, height] of [[1440, 960], [390, 844]]) {
      await page.setViewportSize({ width, height });
      const fits = async (step: string) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const panel = (await card(page).boundingBox())!;
        for (const each of await card(page).getByRole("button").all()) {
          const bounds = (await each.boundingBox())!;
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(panel.x + panel.width);
        }
        await page.screenshot({ path: test.info().outputPath(`1212-${step}-${theme}-${width}.png`), fullPage: true });
      };
      const paint = () => page.evaluate((value) => document.documentElement.setAttribute("data-theme", value), theme);
      await page.goto(`${base}/agents/`);
      await paint();
      await expect(page.getByRole("button", { name: `Clone agent ${long}`, exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath(`1212-list-${theme}-${width}.png`), fullPage: true });
      await openClone(page, source.identifier);
      await paint();
      await expect(page.locator("#agent-sandbox option")).toHaveCount(3);
      await fits("sandbox");
      await chooseSandbox(page, kernel.boxes[0].identifier);
      await nameField(page).fill(`copy ${long}`);
      await agentType(page, "Claude Code").check();
      await expect(notes(page)).toContainText("does not accept it");
      await fits("agent");
      await press(page, "Continue");
      await expect(page.getByText("Loading")).toHaveCount(0);
      await expect(card(page).getByRole("link", { name: "Add provider" })).toBeVisible();
      await fits("providers");
    }
  expect(kernel.sent).toEqual([]);
});
