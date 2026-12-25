"use client";
// What the two guided create flows share (#1211): the step and the identifiers
// kept in the address, the records they name, and the frame around each step.
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { call, reason, Refused } from "@/app/agents/shared";
import { BackLink } from "@/app/_components/design-system-pending/back-link";
import { DividedDialogFooter } from "@/app/_components/design-system-pending/dialog-footer";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { StepIndicator } from "@/design-system/step-indicator";

export type FlowSandbox = {
  name: string;
  identifier: string;
  max_install_count: number;
  hosts: { name: string; display_name?: string; state: string; reason?: string; warning?: string }[];
  agents: { name: string; identifier: string; type: string; providers?: { name: string; removed?: boolean }[] }[];
};

export const go = (to: string) => location.assign(to);
export const sandboxPage = (identifier: string) => `/sandboxes/${encodeURIComponent(identifier)}/overview/`;
export const agentPage = (identifier: string) => `/agents/${encodeURIComponent(identifier)}/`;

function subscribe(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}
// The address's query, or null until the browser has it.
export function useQuery() {
  const search = useSyncExternalStore<string | null>(subscribe, () => window.location.search, () => null);
  return search === null ? null : new URLSearchParams(search);
}
// Replaced, not pushed: Back must not reopen a step that has created something.
export function moveTo(params: Record<string, string | undefined>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  window.history.replaceState(null, "", `${window.location.pathname}?${query}`);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

// The record at url, read when the address first names it and again on reload().
export function useRecord<T>(url: string | null, key: string) {
  const [read, setRead] = useState<{ url: string; value?: T; missing?: boolean; error?: string }>();
  const reload = useCallback(async () => {
    if (!url) return undefined;
    try {
      const value = (await call<Record<string, T>>(url))[key];
      setRead({ url, value });
      return value;
    } catch (cause) {
      const missing = cause instanceof Refused && cause.status === 404;
      // A record already read stays on screen through a failed read.
      setRead((last) => ({ url, value: !missing && last?.url === url ? last.value : undefined, missing, error: reason(cause) }));
      return undefined;
    }
  }, [url, key]);
  useEffect(() => {
    const timer = window.setTimeout(() => void reload(), 0);
    return () => window.clearTimeout(timer);
  }, [reload]);
  const current = read?.url === url ? read : undefined;
  return { value: current?.value, missing: Boolean(current?.missing), error: current?.error ?? "", reload };
}

export const Problem = ({ message }: { message: string }) =>
  message ? <Callout trackingId="create-flow.callout.error" tone="danger" title={message} role="alert" /> : null;

// An address that names something that does not exist.
export const Missing = ({ what, start }: { what: "Sandbox" | "Agent"; start: string }) => (
  <>
    <Problem message={`${what} not found. It may have been deleted.`} />
    <BackLink trackingId="create-flow.link.start-again" href={start}>Start again</BackLink>
  </>
);

export function StepFrame({
  steps,
  current,
  skipped = [],
  above,
  children,
}: {
  steps: string[];
  current: number;
  skipped?: string[];
  // What the flow says between the indicator and the step.
  above?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <StepIndicator
        trackingId="create-flow.step-indicator.progress"
        current={current}
        steps={steps.map((step, index) => (index < current && skipped.includes(step.toLowerCase()) ? `${step}, skipped` : step))}
      />
      {above}
      {/* A long name wraps rather than widening the step, in the choice list too. */}
      <Card trackingId="create-flow.card.step" className="grid min-w-0 grid-cols-1 gap-5 p-4 wrap-anywhere [&_.break-words]:wrap-anywhere [&_fieldset]:min-w-0">
        {children}
      </Card>
    </>
  );
}

// "Cancel" while nothing has been created, "Finish later" afterwards. It saves
// nothing, and sits apart from the step's own buttons.
export const LeaveButton = ({ label, to }: { label: "Cancel" | "Finish later"; to: string }) => (
  <Button trackingId="create-flow.button.leave" type="button" variant="ghost" className="sm:mr-auto" onClick={() => go(to)}>
    {label}
  </Button>
);

export const StepActions = ({ children }: { children: ReactNode }) => (
  <DividedDialogFooter trackingId="create-flow.footer.actions">{children}</DividedDialogFooter>
);
