// The HTTP interface answered in the browser, for tests of the exported GUI that
// need each state of a resource set up exactly.
import type { Page, Route } from "@playwright/test";

export const base = process.env.CLAWRIUM_LIVE_BASE_URL ?? "http://127.0.0.1:31801";

const at = "2026-01-02T03:04:05Z";
export function records() {
  return {
    host: { id: "host-1", name: "edge", address: "edge.test:22", readiness: "ready", actual_state: "ready" } as Record<string, unknown>,
    sandbox: { name: "build tools", identifier: "build-tools", description: "", labels: {}, max_install_count: 1, user: "build-tools", key_fingerprint: "SHA256:fixture", hosts: [], agents: [] },
    agent: { name: "reviewer", identifier: "reviewer", type: "codex", state: "created", state_reason: "", version: "1.0.0", description: "", providers: [], default_provider: "", sandbox: { identifier: "build-tools", name: "build tools" }, hosts: [], created_at: at },
    provider: { name: "team key", type: "codex-api-key", description: "", labels: {}, default_model: "model-a", created_at: at, credential_changed_at: at, agents: [], not_applied: [] },
    providerTypes: [{ type: "codex-api-key", credential: "api-key" }],
    agentTypes: [{ type: "codex", label: "Codex", provider_types: ["codex-api-key"], default_version: "1.0.0" }],
    // Whole lists, where one record of each kind is not enough.
    lists: {} as { hosts?: Record<string, unknown>[]; sandboxes?: Record<string, unknown>[]; agents?: Record<string, unknown>[]; providers?: Record<string, unknown>[] },
    // Agents deleted through the interface, with what each request confirmed.
    deleted: [] as { identifier: string; confirmed: unknown }[],
    // The dashboard's totals, and the recorded activity newest first.
    totals: {
      agents: { total: 0, installed: 0 },
      hosts: { total: 0, attention: 0 },
      providers: { total: 0, valid: 0, used: 0 },
      sandboxes: { total: 0, installed: 0 },
    },
    activity: [] as Record<string, unknown>[],
    // Sections whose list is empty.
    empty: new Set<string>(),
    // Resources that answer 404, and requests held until released.
    gone: new Set<string>(),
    held: new Map<string, Promise<void>>(),
  };
}
type Records = ReturnType<typeof records>;

export async function serve(page: Page, state: Records) {
  const origin = new URL(base).origin;
  // A resource's address is served its section's page, as the kernel does.
  await page.route(
    (url) => /^\/(hosts|sandboxes|agents|providers)\/(?!new\/?$)[^/]+(\/[a-z]+)?\/$/.test(url.pathname),
    async (route) => {
      const section = new URL(route.request().url()).pathname.split("/")[1];
      await route.fulfill({ response: await route.fetch({ url: `${origin}/${section}/` }) });
    },
  );
  const answer = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route(
    (url) => url.pathname.startsWith("/api/") || url.pathname === "/healthz",
    async (route) => {
      const path = decodeURIComponent(new URL(route.request().url()).pathname);
      const method = route.request().method();
      await state.held.get(path);
      if (state.gone.has(path)) return answer(route, { error: "not found" }, 404);
      const change = method === "PATCH" || method === "PUT" ? route.request().postDataJSON() : null;
      const [, , kind, name, extra] = path.split("/");
      if (path === "/healthz") return answer(route, { status: "ok", version: "1", database: "connected", ansible_version: "1" });
      if (kind === "auth") return answer(route, {});
      if (kind === "settings") return answer(route, { default_max_install_count: 1, operation_limit: 1, gui_port: 0 });
      if (kind === "dashboard") return answer(route, state.totals);
      if (kind === "activity") return answer(route, { activity: state.activity, total: state.activity.length, page: 1, size: 50 });
      if (kind === "agent-types") return answer(route, { agent_types: state.agentTypes });
      if (kind === "provider-types") return answer(route, { provider_types: state.providerTypes });
      if (extra === "logs") return answer(route, { operations: [] });
      // One of a given list by its identifier or ID, or else the single record.
      const listed = (of: "hosts" | "sandboxes" | "agents", single: Record<string, unknown>) =>
        state.empty.has(of) ? [] : (state.lists[of] ?? [single]).filter((each) => !state.deleted.some((gone) => gone.identifier === each.identifier));
      const one = (of: "hosts" | "sandboxes" | "agents", single: Record<string, unknown>) =>
        state.lists[of]?.find((each) => each.identifier === name || each.id === name) ?? single;
      if (kind === "hosts") {
        if (change) Object.assign(state.host, change);
        return answer(route, name ? { host: one("hosts", state.host) } : { hosts: listed("hosts", state.host) });
      }
      if (kind === "sandboxes") {
        if (change) Object.assign(state.sandbox, change);
        return answer(route, name ? { sandbox: one("sandboxes", state.sandbox) } : { sandboxes: listed("sandboxes", state.sandbox) });
      }
      if (kind === "agents") {
        if (change) Object.assign(state.agent, change);
        if (method === "DELETE") {
          state.deleted.push({ identifier: name, confirmed: route.request().postDataJSON() });
          return answer(route, { needs_sync: [] });
        }
        return answer(route, name ? { agent: one("agents", state.agent) } : { agents: listed("agents", state.agent) });
      }
      if (kind === "providers") return answer(route, name ? { provider: state.provider } : { providers: state.empty.has("providers") ? [] : (state.lists.providers ?? [state.provider]) });
      return answer(route, { error: `no fixture for ${path}` }, 500);
    },
  );
}
