"use client";
// The guided create agent flow (#1211): Sandbox, Agent, Providers. Choosing the
// sandbox creates nothing. The step and what was created are in the address, so
// a reload continues where it was.
import { FormEvent, useEffect, useState } from "react";
import { call, reason, type Agent, type AgentType } from "@/app/agents/shared";
import { listed } from "@/app/sandboxes/configuration";
import { AgentStep } from "@/app/_components/create-flow/agent-step";
import { agentPage, go, LeaveButton, Missing, moveTo, Problem, sandboxPage, StepActions, StepFrame, useQuery, useRecord, type FlowSandbox } from "@/app/_components/create-flow/flow";
import { ProvidersStep } from "@/app/_components/create-flow/providers-step";
import { Select } from "@/app/_components/design-system-pending/select";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { printable } from "@/lib/printable";

const steps = ["Sandbox", "Agent", "Providers"];
function SandboxStep({ initial }: { initial: string }) {
  const [sandboxes, setSandboxes] = useState<FlowSandbox[] | null>(null);
  const [types, setTypes] = useState<AgentType[]>([]);
  const [chosen, setChosen] = useState(initial);
  const [error, setError] = useState("");
  useEffect(() => {
    Promise.all([call<{ sandboxes: FlowSandbox[] }>("/api/sandboxes"), call<{ agent_types: AgentType[] }>("/api/agent-types")])
      .then(([boxes, kinds]) => {
        setSandboxes(boxes.sandboxes);
        setTypes(kinds.agent_types);
      })
      .catch((cause) => setError(reason(cause)));
  }, []);
  // A sandbox holds at most one agent of each type.
  const full = (box: FlowSandbox) => types.length > 0 && types.every((kind) => box.agents.some((agent) => agent.type === kind.type));
  const box = sandboxes?.find((candidate) => candidate.identifier === chosen && !full(candidate));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (box) moveTo({ step: "agent", sandbox: box.identifier });
  };
  return (
    <form className="grid gap-5" onSubmit={submit}>
      <Problem message={error} />
      <Field
        trackingId="agents.field.sandbox"
        label="Sandbox"
        htmlFor="agent-sandbox"
        hint={
          <>
            {sandboxes?.length === 0 ? "There are no sandboxes yet." : "The sandbox cannot be changed later."}{" "}
            <a className="ds-link" href="/sandboxes/new/">Create sandbox</a>
          </>
        }
      >
        <Select id="agent-sandbox" value={box?.identifier ?? ""} onChange={(event) => setChosen(event.target.value)} required>
          <option value="">Choose a sandbox</option>
          {(sandboxes ?? []).map((candidate) => (
            <option key={candidate.identifier} value={candidate.identifier} disabled={full(candidate)}>
              {printable(candidate.name)}
              {full(candidate) ? ` (already has ${listed(types.map((kind) => `a ${kind.label}`))} agent)` : ""}
            </option>
          ))}
        </Select>
      </Field>
      <StepActions>
        <LeaveButton label="Cancel" to="/agents/" />
        <Button trackingId="agents.create.next" type="submit" variant="primary" disabled={!box}>
          Continue
        </Button>
      </StepActions>
    </form>
  );
}

function CreateAgent({ query }: { query: URLSearchParams }) {
  const id = query.get("sandbox") ?? "";
  const agentId = query.get("agent") ?? "";
  const asked = query.get("step") ?? "";
  // "Add agent" on a sandbox's page names the sandbox and no step.
  const step = ["sandbox", "agent", "providers"].includes(asked) ? asked : id ? "agent" : "sandbox";
  const sandbox = useRecord<FlowSandbox>(step !== "sandbox" && id ? "/api/sandboxes/" + encodeURIComponent(id) : null, "sandbox");
  const agent = useRecord<Agent>(step === "providers" && agentId ? "/api/agents/" + encodeURIComponent(agentId) : null, "agent");

  if (step === "sandbox")
    return (
      <StepFrame steps={steps} current={0}>
        <SandboxStep initial={id} />
      </StepFrame>
    );
  if (!id || sandbox.missing) return <Missing what="Sandbox" start="/agents/new/" />;
  const creating = step === "agent";
  if (!creating && (!agentId || agent.missing || (agent.value && agent.value.sandbox.identifier !== id)))
    return <Missing what="Agent" start="/agents/new/" />;
  if (!sandbox.value || (!creating && !agent.value))
    return sandbox.error || agent.error ? <Problem message={sandbox.error || agent.error} /> : <p>Loading…</p>;

  return (
    <StepFrame steps={steps} current={creating ? 1 : 2}>
      {creating ? (
        <>
          <p className="flex flex-wrap items-center gap-2">
            <span className="wrap-anywhere">
              Sandbox: <strong>{printable(sandbox.value.name)}</strong>
            </span>
            <Button trackingId="agents.create.change" type="button" variant="outline" size="sm" onClick={() => moveTo({ step: "sandbox", sandbox: id })}>
              Change
            </Button>
          </p>
          <AgentStep
            key={id}
            sandbox={sandbox.value}
            onRefused={sandbox.reload}
            onCreated={(created) => moveTo({ step: "providers", sandbox: id, agent: created.identifier })}
            actions={<LeaveButton label="Cancel" to="/agents/" />}
          />
        </>
      ) : (
        <ProvidersStep
          key={agentId}
          agent={agent.value!}
          leave={<LeaveButton label="Finish later" to={agentPage(agentId)} />}
          buttons={[
            { label: "Open the sandbox to install it", then: () => go(sandboxPage(id)) },
            { label: "Done — open the agent", primary: true, then: () => go(agentPage(agentId)) },
          ]}
        />
      )}
    </StepFrame>
  );
}

export default function CreateAgentPage() {
  const query = useQuery();
  return (
    <PreviewShell className={styles.shell} title="Agents" subtitle="Create agent" active="/agents">
      {query ? <CreateAgent query={query} /> : <p>Loading…</p>}
    </PreviewShell>
  );
}
