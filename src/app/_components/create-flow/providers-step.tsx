"use client";
// The Providers step of both create flows, and the provider choices the clone
// flow shows too. The step's buttons save what changed, with one request for the
// providers and the default, and none when nothing differs.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { acceptedNames, call, kindName, reason, send, type Agent, type AgentType, type Change, type Held, type Provider } from "@/app/agents/shared";
import { listed } from "@/app/sandboxes/configuration";
import { ChoiceList } from "@/app/_components/design-system-pending/choice-list";
import { Badge } from "@/design-system/badge";
import { Button } from "@/design-system/button";
import { printable } from "@/lib/printable";
import { Problem, StepActions } from "./flow";

const live = (agent: Agent) => agent.providers.filter((provider) => !provider.removed).map((provider) => provider.name);

export type SaveButton = {
  label: string;
  primary?: boolean;
  // Given how many providers the agent has once saved.
  then: (providers: number) => void | Promise<void>;
};

// What an agent of the type can be offered. read() fetches it again.
export function useOffered(type: string) {
  const [types, setTypes] = useState<AgentType[]>([]);
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [error, setError] = useState("");
  const read = useCallback(async () => {
    const [kinds, offered] = await Promise.all([
      call<{ agent_types: AgentType[] }>("/api/agent-types"),
      call<{ providers: Provider[] }>("/api/providers"),
    ]);
    setTypes(kinds.agent_types);
    setProviders(offered.providers);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => void read().catch((cause) => setError(reason(cause))), 0);
    return () => window.clearTimeout(timer);
  }, [read]);
  const kind = types.find((candidate) => candidate.type === type);
  const usable = (providers ?? []).filter((provider) => kind?.provider_types.includes(provider.type));
  return { types, kind, providers, usable, error, setError, read };
}

export function ProviderChoices({
  offered,
  chosen,
  defaultName,
  onChoose,
  onDefault,
}: {
  offered: ReturnType<typeof useOffered>;
  chosen: string[];
  defaultName: string;
  onChoose: (chosen: string[]) => void;
  onDefault: (name: string) => void;
}) {
  const { kind, providers, usable, error } = offered;
  if (providers === null || !kind) return !error && <p>Loading providers…</p>;
  if (usable.length === 0)
    return (
      <p>
        {providers.length ? `No provider of a type ${kind.label} accepts exists.` : "No providers exist."} An agent needs one to use a model.
        Accepted provider types: {acceptedNames(kind)}. <a className="ds-link" href="/providers/new/">Add provider</a>
      </p>
    );
  return (
    <ChoiceList
      legend="Providers"
      name="providers"
      multiple
      hint="The agent uses the default provider."
      choices={usable.map((provider) => ({
        id: provider.name,
        label: printable(provider.name),
        detail: kindName(provider.type),
        extra:
          provider.name === defaultName ? (
            <Badge trackingId="create-flow.badge.default">Default</Badge>
          ) : (
            <Button trackingId="create-flow.button.make-default" type="button" variant="ghost" size="sm" aria-label={`Set ${printable(provider.name)} as default`} onClick={() => onDefault(provider.name)}>
              Set as default
            </Button>
          ),
      }))}
      chosen={chosen}
      onChange={onChoose}
    />
  );
}

// The source's providers that a clone cannot take.
export function LeftOut({ deleted, defaultName }: { deleted: Held[]; defaultName?: string }) {
  if (!deleted.length) return null;
  return (
    <p role="status" className="wrap-anywhere">
      Left out because {deleted.length === 1 ? "it was" : "they were"} deleted: {listed(deleted.map((provider) => printable(provider.name)))}.
      {deleted.some((provider) => provider.default) && defaultName && ` The default is now ${printable(defaultName)}.`}
    </p>
  );
}

export function ProvidersStep({ agent, leave, buttons }: { agent: Agent; leave: ReactNode; buttons: SaveButton[] }) {
  const offered = useOffered(agent.type);
  const { kind, providers, usable, error, setError, read } = offered;
  // The agent as the step last showed it: what a change is measured against.
  const [shown, setShown] = useState(agent);
  const [held, setHeld] = useState(() => live(agent));
  const [preferred, setPreferred] = useState(agent.default_provider);
  const [busy, setBusy] = useState(false);
  const url = "/api/agents/" + encodeURIComponent(agent.identifier);

  const chosen = usable.filter((provider) => held.includes(provider.name)).map((provider) => provider.name);
  const defaultName = chosen.includes(preferred) ? preferred : (chosen[0] ?? "");
  const deleted = shown.providers.filter((provider) => provider.removed);

  const save = async (then: SaveButton["then"]) => {
    const before = live(shown);
    const change: Change = {
      add_providers: chosen.filter((name) => !before.includes(name)),
      remove_providers: before.filter((name) => !chosen.includes(name)),
      default_provider: defaultName,
    };
    if (!change.add_providers!.length && !change.remove_providers!.length && (!defaultName || defaultName === shown.default_provider))
      return then(chosen.length);
    setError("");
    setBusy(true);
    try {
      await send(url, "PATCH", change);
      await then(chosen.length);
    } catch (cause) {
      setError(reason(cause));
      // A provider may be gone or changed, or the agent edited elsewhere.
      try {
        const [latest] = await Promise.all([call<{ agent: Agent }>(url), read()]);
        const now = live(latest.agent);
        setHeld((current) => [
          ...current.filter((name) => now.includes(name) || !before.includes(name)),
          ...now.filter((name) => !before.includes(name)),
        ]);
        setShown(latest.agent);
      } catch {
        // The refusal stays on screen; the next try reads again.
      }
    }
    setBusy(false);
  };

  return (
    <div className="grid grid-cols-1 gap-5">
      <Problem message={error} />
      <p className="wrap-anywhere">
        Providers for the agent <strong>{printable(shown.name)}</strong>.
      </p>
      {deleted.length > 0 && (
        <p role="status" className="wrap-anywhere">
          Deleted and still listed by the agent: {listed(deleted.map((provider) => printable(provider.name)))}.
        </p>
      )}
      <ProviderChoices offered={offered} chosen={chosen} defaultName={defaultName} onChoose={setHeld} onDefault={setPreferred} />
      <StepActions>
        {leave}
        {buttons.map((button) => (
          <Button
            key={button.label}
            trackingId="create-flow.button.save-providers"
            type="button"
            variant={button.primary ? "primary" : "outline"}
            // Until the list is read, nothing on screen says what would be saved.
            disabled={busy || !providers || !kind}
            onClick={() => void save(button.then)}
          >
            {button.label}
          </Button>
        ))}
      </StepActions>
    </div>
  );
}
