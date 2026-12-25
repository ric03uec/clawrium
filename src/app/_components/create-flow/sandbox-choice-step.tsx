"use client";
// The Sandbox step of the create agent flow and of the clone flow. It chooses a
// sandbox and creates nothing.
import { FormEvent, useEffect, useState } from "react";
import { call, reason, type AgentType } from "@/app/agents/shared";
import { listed } from "@/app/sandboxes/configuration";
import { Select } from "@/app/_components/design-system-pending/select";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { printable } from "@/lib/printable";
import { LeaveButton, Problem, StepActions, type FlowSandbox } from "./flow";

export function SandboxChoiceStep({ initial, onContinue }: { initial: string; onContinue: (sandbox: string) => void }) {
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
    if (box) onContinue(box.identifier);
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
