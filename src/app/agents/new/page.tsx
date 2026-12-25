"use client";
// The guided create agent flow (#1211): Sandbox, Agent, Providers. Choosing the
// sandbox creates nothing. The step and what was created are in the address, so
// a reload continues where it was. An address naming a source agent opens the
// clone flow (#1212) instead.
import { type Agent } from "@/app/agents/shared";
import { AgentStep } from "@/app/_components/create-flow/agent-step";
import { agentPage, go, LeaveButton, Missing, moveTo, Problem, sandboxPage, StepFrame, useQuery, useRecord, type FlowSandbox } from "@/app/_components/create-flow/flow";
import { CloneFlow } from "@/app/_components/create-flow/clone-flow";
import { ProvidersStep } from "@/app/_components/create-flow/providers-step";
import { SandboxChoiceStep } from "@/app/_components/create-flow/sandbox-choice-step";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { Button } from "@/design-system/button";
import { printable } from "@/lib/printable";

const steps = ["Sandbox", "Agent", "Providers"];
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
        <SandboxChoiceStep initial={id} onContinue={(chosen) => moveTo({ step: "agent", sandbox: chosen })} />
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
  const source = query?.get("clone");
  return (
    <PreviewShell className={styles.shell} title="Agents" subtitle="Create agent" active="/agents">
      {!query ? <p>Loading…</p> : source ? <CloneFlow key={source} source={source} /> : <CreateAgent query={query} />}
    </PreviewShell>
  );
}
