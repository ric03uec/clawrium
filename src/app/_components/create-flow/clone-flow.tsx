"use client";
// The create agent flow opened by Clone (#1212): Sandbox, Agent, Providers,
// filled in from the source agent, which is only read. Everything can be changed
// and nothing is created until the last step, with one request. Only the source
// is in the address, so a reload starts again at the first step.
import { FormEvent, useState } from "react";
import { agentName, reason, send, type Agent } from "@/app/agents/shared";
import { listed } from "@/app/sandboxes/configuration";
import { Button } from "@/design-system/button";
import { printable } from "@/lib/printable";
import { KindFields, NameField } from "./agent-step";
import { agentPage, go, LeaveButton, Missing, Problem, StepActions, StepFrame, useRecord, type FlowSandbox } from "./flow";
import { LeftOut, ProviderChoices, useOffered } from "./providers-step";
import { SandboxChoiceStep } from "./sandbox-choice-step";

const steps = ["Sandbox", "Agent", "Providers"];

// What the operator has changed. Anything null is still the source's.
type Draft = {
  name: string;
  type: string | null;
  version: string | null;
  description: string | null;
  providers: string[] | null;
  preferred: string | null;
};
type StepProps = { source: Agent; draft: Draft; change: (changed: Partial<Draft>) => void; onBack: () => void };

// The providers the clone would take, and the ones it cannot.
function useCarried(source: Agent, draft: Draft) {
  const type = draft.type ?? source.type;
  const offered = useOffered(type);
  const { kind, providers, usable } = offered;
  const held = draft.providers ?? source.providers.filter((provider) => !provider.removed).map((provider) => provider.name);
  const names = usable.map((provider) => provider.name);
  const chosen = held.filter((name) => names.includes(name));
  const preferred = draft.preferred ?? source.default_provider;
  const defaultName = chosen.includes(preferred) ? preferred : (chosen[0] ?? "");
  const deleted = source.providers.filter((provider) => provider.removed || (providers && !providers.some((each) => each.name === provider.name)));
  const unaccepted = kind ? held.filter((name) => providers?.some((each) => each.name === name) && !names.includes(name)) : [];
  const leftOut = (
    <>
      <LeftOut deleted={deleted} defaultName={defaultName} />
      {unaccepted.length > 0 && (
        <p role="status" className="wrap-anywhere">
          Left out because a {agentName(type)} agent does not accept {unaccepted.length === 1 ? "it" : "them"}: {listed(unaccepted.map(printable))}.
          {unaccepted.includes(preferred) && defaultName && ` The default is now ${printable(defaultName)}.`}
        </p>
      )}
    </>
  );
  return { type, offered, held, names, chosen, defaultName, leftOut };
}

const Cancel = () => <LeaveButton label="Cancel" to="/agents/" />;
const Back = ({ to, disabled }: { to: () => void; disabled?: boolean }) => (
  <Button trackingId="agents.clone.back" type="button" variant="outline" disabled={disabled} onClick={to}>
    Back
  </Button>
);

function CloneAgentStep({ source, draft, change, onBack, sandboxId, onContinue }: StepProps & { sandboxId: string; onContinue: (into: FlowSandbox) => void }) {
  // Read each time the step opens: the sandbox may have gained an agent.
  const sandbox = useRecord<FlowSandbox>("/api/sandboxes/" + encodeURIComponent(sandboxId), "sandbox");
  const { type, offered, leftOut } = useCarried(source, draft);
  const { types, kind, error } = offered;

  const box = sandbox.value;
  if (!box)
    return (
      <>
        <Problem message={sandbox.missing ? "Sandbox not found. It may have been deleted." : sandbox.error} />
        {!sandbox.error && <p>Loading…</p>}
        <StepActions>
          <Cancel />
          <Back to={onBack} />
        </StepActions>
      </>
    );

  const occupant = (of: string) => box.agents.find((agent) => agent.type === of);
  const full = types.length > 0 && types.every((candidate) => occupant(candidate.type));
  const blocked = !kind || Boolean(occupant(type)) || !draft.name.trim();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!blocked) onContinue(box);
  };
  return (
    <form className="grid grid-cols-1 gap-5" onSubmit={submit}>
      <Problem message={error} />
      <p className="wrap-anywhere">
        Sandbox: <strong>{printable(box.name)}</strong>
      </p>
      <p className="wrap-anywhere text-muted-foreground">
        Cloned from the agent {printable(source.name)} in sandbox {printable(source.sandbox.name)}. The original is not changed.
      </p>
      {full && (
        <p role="status">This sandbox already has {listed(types.map((candidate) => `a ${candidate.label}`))} agent.</p>
      )}
      <NameField value={draft.name} onChange={(name) => change({ name })} />
      <KindFields
        types={types}
        sandbox={box}
        type={type}
        // Each type has its own release. Going back to the source's type brings
        // the source's version and providers back.
        onType={(next) => change(next === source.type ? { type: null, version: null, providers: null, preferred: null } : { type: next, version: null })}
        version={draft.version ?? (type === source.type ? source.version : (kind?.default_version ?? ""))}
        onVersion={(version) => change({ version })}
        description={draft.description ?? source.description}
        onDescription={(description) => change({ description })}
      />
      {leftOut}
      <StepActions>
        <Cancel />
        <Back to={onBack} />
        <Button trackingId="agents.clone.next" type="submit" variant="primary" disabled={blocked}>
          Continue
        </Button>
      </StepActions>
    </form>
  );
}

function CloneProvidersStep({ source, draft, change, onBack, into }: StepProps & { into: FlowSandbox }) {
  const { type, offered, held, names, chosen, defaultName, leftOut } = useCarried(source, draft);
  const { kind, providers, error, setError, read } = offered;
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setError("");
    setBusy(true);
    try {
      const body = await send<{ agent: Agent }>("/api/agents", "POST", {
        name: draft.name,
        type,
        sandbox: into.identifier,
        version: draft.version ?? (type === source.type ? source.version : kind!.default_version),
        description: draft.description ?? source.description,
        providers: chosen,
        default_provider: defaultName,
      });
      go(agentPage(body.agent.identifier));
    } catch (cause) {
      setError(reason(cause));
      // A provider may be gone or changed; the refusal stays if this fails.
      await read().catch(() => undefined);
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-5">
      <Problem message={error} />
      <p className="wrap-anywhere">
        Agent: <strong>{printable(draft.name)}</strong>, {agentName(type)}, in sandbox {printable(into.name)}
      </p>
      {leftOut}
      <ProviderChoices
        offered={offered}
        chosen={chosen}
        defaultName={defaultName}
        // What this type does not accept is kept for a type that does.
        onChoose={(next) => change({ providers: [...held.filter((name) => !names.includes(name)), ...next] })}
        onDefault={(preferred) => change({ preferred })}
      />
      <StepActions>
        <Cancel />
        <Back to={onBack} disabled={busy} />
        <Button
          trackingId="agents.clone.create"
          type="button"
          variant="primary"
          // Until the list is read, nothing on screen says what would be created.
          disabled={busy || !providers || !kind}
          onClick={() => void create()}
        >
          {busy ? "Cloning…" : "Clone agent and open it"}
        </Button>
      </StepActions>
    </div>
  );
}

export function CloneFlow({ source: identifier }: { source: string }) {
  const source = useRecord<Agent>("/api/agents/" + encodeURIComponent(identifier), "agent");
  const [draft, setDraft] = useState<Draft>({ name: "", type: null, version: null, description: null, providers: null, preferred: null });
  const [step, setStep] = useState(0);
  const [sandbox, setSandbox] = useState("");
  const [into, setInto] = useState<FlowSandbox | null>(null);
  const change = (changed: Partial<Draft>) => setDraft((current) => ({ ...current, ...changed }));

  if (source.missing) return <Missing what="Agent" start="/agents/new/" />;
  if (!source.value) return source.error ? <Problem message={source.error} /> : <p>Loading…</p>;

  const shared = { source: source.value, draft, change };
  return (
    <StepFrame steps={steps} current={step}>
      {step === 0 ? (
        <SandboxChoiceStep
          initial={sandbox}
          onContinue={(chosen) => {
            setSandbox(chosen);
            setStep(1);
          }}
        />
      ) : step === 1 ? (
        <CloneAgentStep
          {...shared}
          sandboxId={sandbox}
          onBack={() => setStep(0)}
          onContinue={(box) => {
            setInto(box);
            setStep(2);
          }}
        />
      ) : (
        <CloneProvidersStep {...shared} into={into!} onBack={() => setStep(1)} />
      )}
    </StepFrame>
  );
}
