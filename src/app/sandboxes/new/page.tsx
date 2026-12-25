"use client";
// The guided create sandbox flow (#1211): Sandbox, Agent, Providers, Host. The
// step and what has been created are in the address, so a reload continues
// where it was.
import { FormEvent, useEffect, useState } from "react";
import { call, reason, send, type Agent } from "@/app/agents/shared";
import { AgentStep } from "@/app/_components/create-flow/agent-step";
import { LeaveButton, Missing, moveTo, Problem, sandboxPage, StepActions, StepFrame, useQuery, useRecord, type FlowSandbox } from "@/app/_components/create-flow/flow";
import { ProvidersStep } from "@/app/_components/create-flow/providers-step";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { PreviewShell } from "@/app/_components/preview-shell";
import styles from "@/app/_components/narrow-shell.module.css";
import { Button } from "@/design-system/button";
import { Field } from "@/design-system/field";
import { Input } from "@/design-system/input";
import { Textarea } from "@/design-system/textarea";
import { printable } from "@/lib/printable";
import { listed } from "../configuration";
import { HostStep, isInstalled } from "./host-step";

const steps = ["Sandbox", "Agent", "Providers", "Host"];
function SandboxStep() {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [maximum, setMaximum] = useState("");
  const [defaultMax, setDefaultMax] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    call<{ default_max_install_count: number }>("/api/settings")
      .then((settings) => setDefaultMax(settings.default_max_install_count))
      .catch(() => setError("Unable to load the default max install count."));
  }, []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    const count = maximum.trim();
    if (count && (!Number.isInteger(+count) || +count < 1)) {
      setError("Max install count must be a whole number of 1 or more.");
      return;
    }
    setBusy(true);
    try {
      const { sandbox } = await send<{ sandbox: FlowSandbox }>("/api/sandboxes", "POST", {
        name,
        description,
        labels: {},
        ...(count ? { max_install_count: +count } : {}),
      });
      moveTo({ step: "agent", sandbox: sandbox.identifier });
    } catch (cause) {
      setError(reason(cause));
      setBusy(false);
    }
  };
  return (
    <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
      <Problem message={error} />
      <Field trackingId="sandboxes.field.name" label="Name" htmlFor="sandbox-name" hint="Unique name for this sandbox.">
        <Input id="sandbox-name" trackingId="sandboxes.name.input" placeholder="build-tools" value={name} onChange={(event) => setName(event.target.value)} required />
      </Field>
      <Field
        trackingId="sandboxes.field.maximum"
        label="Max install count"
        htmlFor="sandbox-max"
        hint={`Maximum number of hosts. Leave empty for the default${defaultMax === null ? "" : `, ${defaultMax}`}.`}
      >
        <Input id="sandbox-max" trackingId="sandboxes.maximum.input" type="number" min="1" placeholder={defaultMax === null ? undefined : String(defaultMax)} value={maximum} onChange={(event) => setMaximum(event.target.value)} />
      </Field>
      <Field trackingId="sandboxes.field.description" label="Description (optional)" htmlFor="sandbox-description" hint="Purpose of this sandbox.">
        <Textarea id="sandbox-description" trackingId="sandboxes.description.input" placeholder="Tools for code review" value={description} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <StepActions>
        <LeaveButton label="Cancel" to="/sandboxes/" />
        <Button trackingId="sandboxes.create.button" type="submit" variant="primary" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create sandbox and continue"}
        </Button>
      </StepActions>
    </form>
  );
}

function CreateSandbox({ query }: { query: URLSearchParams }) {
  const id = query.get("sandbox") ?? "";
  const agentId = query.get("agent") ?? "";
  const asked = query.get("step") ?? "";
  const step = ["agent", "providers", "host"].includes(asked) ? asked : id ? "agent" : "sandbox";
  const skipped = (query.get("skipped") ?? "").split(",").filter(Boolean);
  const current = ["sandbox", "agent", "providers", "host"].indexOf(step);
  const sandbox = useRecord<FlowSandbox>(step !== "sandbox" && id ? "/api/sandboxes/" + encodeURIComponent(id) : null, "sandbox");
  const agent = useRecord<Agent>(step !== "sandbox" && agentId ? "/api/agents/" + encodeURIComponent(agentId) : null, "agent");

  if (step === "sandbox")
    return (
      <StepFrame steps={steps} current={0}>
        <SandboxStep />
      </StepFrame>
    );
  const missing = <Missing what="Sandbox" start="/sandboxes/new/" />;
  if (!id || sandbox.missing) return missing;
  if ((step === "providers" && !agentId) || (agentId && (agent.missing || (agent.value && agent.value.sandbox.identifier !== id))))
    return <Missing what="Agent" start="/sandboxes/new/" />;
  if (!sandbox.value || (agentId && !agent.value))
    return sandbox.error || agent.error ? <Problem message={sandbox.error || agent.error} /> : <p>Loading…</p>;

  const params = { sandbox: id, agent: agentId, skipped: skipped.join(",") };
  // The step that follows reads the sandbox as this one left it.
  const advance = async (to: string, more: Record<string, string> = {}, ...names: string[]) => {
    await sandbox.reload();
    moveTo({ ...params, ...more, step: to, skipped: [...skipped, ...names].join(",") });
  };
  const leave = <LeaveButton label="Finish later" to={sandboxPage(id)} />;
  const agents = sandbox.value.agents.map((each) => printable(each.name));
  const installed = step === "host" && sandbox.value.hosts.some(isInstalled);
  return (
    <StepFrame
      steps={steps}
      current={installed ? steps.length : current}
      skipped={skipped}
      above={
        <p className="wrap-anywhere">
          Sandbox{" "}
          <a className="ds-link" href={sandboxPage(id)}>
            {printable(sandbox.value.name)}
          </a>{" "}
          (<CodeText>{id}</CodeText>) exists.{" "}
          {agents.length ? `${agents.length === 1 ? "Its agent is" : "Its agents are"} ${listed(agents)}.` : "It has no agent yet."}
        </p>
      }
    >
      {step === "agent" ? (
        <AgentStep
          sandbox={sandbox.value}
          onRefused={sandbox.reload}
          onCreated={(created) => void advance("providers", { agent: created.identifier })}
          actions={
            <>
              {leave}
              <Button trackingId="create-flow.button.skip" type="button" variant="outline" onClick={() => void advance("host", {}, "agent", "providers")}>
                Skip this step
              </Button>
            </>
          }
        />
      ) : step === "providers" ? (
        <ProvidersStep
          key={agentId}
          agent={agent.value!}
          leave={leave}
          buttons={[{ label: "Continue", primary: true, then: (count) => advance("host", {}, ...(count ? [] : ["providers"])) }]}
        />
      ) : (
        <HostStep sandbox={sandbox.value} chosen={query.get("host")} params={{ ...params, step: "host" }} refresh={sandbox.reload} />
      )}
    </StepFrame>
  );
}

export default function CreateSandboxPage() {
  const query = useQuery();
  return (
    <PreviewShell className={styles.shell} title="Sandboxes" subtitle="Create sandbox" active="/sandboxes">
      {query ? <CreateSandbox query={query} /> : <p>Loading…</p>}
    </PreviewShell>
  );
}
