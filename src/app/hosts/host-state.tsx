// A host, sandbox or operation state: the bundle's status light and its word.

import {
  StatusLight,
  type StatusLightTone,
} from "@/design-system/status-light";

const tones: Record<string, StatusLightTone> = {
  ready: "green",
  succeeded: "green",
  installed: "green",
  verified: "yellow",
  initializing: "yellow",
  installing: "yellow",
  waiting: "yellow",
  running: "yellow",
  failed: "red",
  interrupted: "red",
  unreachable: "red",
};

// The word a host is shown with, on the Hosts list and in Topology.
export const hostStateValue = (host: { readiness?: string; actual_state?: string }) =>
  host.readiness || host.actual_state || "unknown";

export function HostState({ value }: { value: string }) {
  return (
    <span className="inline-flex items-center gap-2" data-state={value}>
      <StatusLight trackingId="hosts.status-light.state" tone={tones[value]} />
      {value}
    </span>
  );
}
