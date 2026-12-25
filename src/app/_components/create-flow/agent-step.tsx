"use client";
// The Agent step of both create flows: a new agent, or a clone of an existing
// one under another name. It creates exactly one agent in the given sandbox;
// the source of a clone is only read.
import { FormEvent, useCallback, useEffect, useState, type ReactNode } from "react";
import { acceptedNames, AgentKind, agentName, call, reason, send, type Agent, type AgentType } from "@/app/agents/shared";
import { listed } from "@/app/sandboxes/configuration";
import { ChoiceList } from "@/app/_components/design-system-pending/choice-list";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";
import { PickerDialog } from "@/design-system/picker-dialog";
import { SegmentedControl } from "@/design-system/segmented-control";
import { Textarea } from "@/design-system/textarea";
import { printable } from "@/lib/printable";
import { Problem, StepActions, type FlowSandbox } from "./flow";
import { LeftOut } from "./providers-step";

export const NameField = ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
  <Field trackingId="create-flow.field.agent-name" label="Name" htmlFor="agent-name" hint="Unique name for this agent.">
    <Input id="agent-name" trackingId="create-flow.input.agent-name" placeholder="reviewer" value={value} onChange={(event) => onChange(event.target.value)} required />
  </Field>
);

// A type the sandbox already has cannot be chosen, and names the agent there.
export function KindFields({
  types,
  sandbox,
  type,
  onType,
  version,
  onVersion,
  description,
  onDescription,
}: {
  types: AgentType[];
  sandbox: FlowSandbox;
  type: string;
  onType: (type: string) => void;
  version: string;
  onVersion: (version: string) => void;
  description: string;
  onDescription: (description: string) => void;
}) {
  const kind = types.find((candidate) => candidate.type === type);
  const occupant = (of: string) => sandbox.agents.find((agent) => agent.type === of);
  return (
    <>
      <ChoiceList
        legend="Agent type"
        name="agent-type"
        choices={types.map((candidate) => ({
          id: candidate.type,
          label: <AgentKind type={candidate.type} />,
          disabled: Boolean(occupant(candidate.type)),
          detail: occupant(candidate.type) && `already in this sandbox: ${printable(occupant(candidate.type)!.name)}`,
        }))}
        chosen={[type]}
        hint={kind && `Accepted provider types: ${acceptedNames(kind)}.`}
        onChange={([next]) => onType(next)}
      />
      <Field trackingId="create-flow.field.agent-version" label="Version" htmlFor="agent-version" hint={`The ${kind?.label ?? "agent"} release to install.`}>
        <Input id="agent-version" trackingId="create-flow.input.agent-version" value={version} onChange={(event) => onVersion(event.target.value)} />
      </Field>
      <Field trackingId="create-flow.field.agent-description" label="Description (optional)" htmlFor="agent-description">
        <Textarea id="agent-description" trackingId="create-flow.textarea.agent-description" placeholder="Reviews pull requests" value={description} onChange={(event) => onDescription(event.target.value)} />
      </Field>
    </>
  );
}

export function AgentStep({
  sandbox,
  onCreated,
  onRefused,
  actions,
}: {
  sandbox: FlowSandbox;
  onCreated: (agent: Agent) => void;
  // The sandbox may have gained an agent since it was read.
  onRefused: () => Promise<unknown>;
  // The flow's own buttons, before the step's primary one.
  actions: ReactNode;
}) {
  const [types, setTypes] = useState<AgentType[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [mode, setMode] = useState("new");
  const [name, setName] = useState("");
  const [picked, setPicked] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [source, setSource] = useState<Agent | null>(null);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const occupant = (type: string) => sandbox.agents.find((agent) => agent.type === type);

  const read = useCallback(async () => {
    const [kinds, all] = await Promise.all([
      call<{ agent_types: AgentType[] }>("/api/agent-types"),
      call<{ agents: Agent[] }>("/api/agents"),
    ]);
    setTypes(kinds.agent_types);
    setAgents(all.agents);
    // What is cloned is what the step shows.
    setSource((current) => (current ? (all.agents.find((agent) => agent.identifier === current.identifier) ?? null) : null));
    return kinds.agent_types;
  }, []);
  useEffect(() => {
    // The choice is made once, so that it never moves by itself later.
    const first = async () => {
      const kinds = await read();
      setPicked((kinds.find((kind) => !sandbox.agents.some((agent) => agent.type === kind.type)) ?? kinds[0])?.type ?? "");
    };
    const timer = window.setTimeout(() => void first().catch((cause) => setError(reason(cause))), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the sandbox the step opened on
  }, [read]);

  const copying = mode === "clone" && agents.length > 0;
  const kind = types.find((candidate) => candidate.type === picked);
  const type = copying ? source?.type : kind?.type;
  const taken = type ? occupant(type) : undefined;
  const full = types.length > 0 && types.every((candidate) => occupant(candidate.type));
  const copied = (source?.providers ?? []).filter((provider) => !provider.removed);
  const deleted = (source?.providers ?? []).filter((provider) => provider.removed);
  // A deleted default passes to the first provider that is left.
  const copiedDefault = copied.find((provider) => provider.default) ?? copied[0];
  const blocked = !type || Boolean(taken) || !name.trim();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (blocked) return;
    setError("");
    setBusy(true);
    try {
      const body = await send<{ agent: Agent }>("/api/agents", "POST", {
        name,
        type,
        sandbox: sandbox.identifier,
        ...(copying && source
          ? {
              version: source.version,
              description: source.description,
              providers: copied.map((provider) => provider.name),
              default_provider: copiedDefault?.name ?? "",
            }
          : { version: version ?? kind!.default_version, description }),
      });
      onCreated(body.agent);
    } catch (cause) {
      setError(reason(cause));
      await Promise.all([read(), onRefused()]).catch(() => undefined);
      setBusy(false);
    }
  };

  return (
    <form className="grid grid-cols-1 gap-5" onSubmit={(event) => void submit(event)}>
      <Problem message={error} />
      {full && (
        <p role="status">This sandbox already has {listed(types.map((candidate) => `a ${candidate.label}`))} agent.</p>
      )}
      {agents.length > 0 && (
        <SegmentedControl
          trackingId="create-flow.segmented.agent-source"
          label="How to create the agent"
          className="justify-self-start"
          options={[
            { value: "new", label: "Create a new agent" },
            { value: "clone", label: "Clone an existing agent" },
          ]}
          value={mode}
          onValueChange={setMode}
        />
      )}
      {copying && (
        <div className="grid grid-cols-1 gap-3">
          <Button trackingId="create-flow.button.select-agent" type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => setPicking(true)}>
            {source ? "Select another agent" : "Select agent"}
          </Button>
          <p className="text-sm text-muted-foreground">An agent belongs to one sandbox, so this makes a copy here. The original is not changed.</p>
          {source && (
            <KeyValueList trackingId="create-flow.key-value-list.source">
              <KeyValueItem label="Clone of">{printable(source.name)} in {printable(source.sandbox.name)}</KeyValueItem>
              <KeyValueItem label="Type"><AgentKind type={source.type} /></KeyValueItem>
              <KeyValueItem label="Version"><CodeText>{source.version}</CodeText></KeyValueItem>
              <KeyValueItem label="Description">{source.description || "None"}</KeyValueItem>
              <KeyValueItem label="Providers">
                <span className="wrap-anywhere">
                  {copied.map((provider) => printable(provider.name) + (provider === copiedDefault ? " (default)" : "")).join(", ") || "None"}
                </span>
              </KeyValueItem>
            </KeyValueList>
          )}
          <LeftOut deleted={deleted} defaultName={copiedDefault?.name} />
          {taken && (
            <p role="status">
              This sandbox already has a {agentName(taken.type)} agent: {printable(taken.name)}.
            </p>
          )}
        </div>
      )}
      <NameField value={name} onChange={setName} />
      {!copying && (
        <KindFields
          types={types}
          sandbox={sandbox}
          type={picked}
          onType={(next) => {
            setPicked(next);
            // Each type has its own release.
            setVersion(null);
          }}
          version={version ?? kind?.default_version ?? ""}
          onVersion={setVersion}
          description={description}
          onDescription={setDescription}
        />
      )}
      <StepActions>
        {actions}
        <Button trackingId="create-flow.button.create-agent" type="submit" variant="primary" disabled={busy || blocked}>
          {busy ? "Creating…" : copying ? "Clone agent and continue" : "Create agent and continue"}
        </Button>
      </StepActions>
      {picking && (
        <PickerDialog
          open
          onOpenChange={(open) => {
            if (!open) setPicking(false);
          }}
          trackingId="create-flow.picker.source-agent"
          title="Select agent to clone"
          searchPlaceholder="Search agents…"
          items={agents.map((agent) => ({
            id: agent.identifier,
            label: printable(agent.name),
            detail: `${agentName(agent.type)} · ${printable(agent.sandbox.name)}`,
          }))}
          onPick={(identifier) => {
            setSource(agents.find((agent) => agent.identifier === identifier) ?? null);
            setError("");
            setPicking(false);
          }}
        />
      )}
    </form>
  );
}
