import { Button } from "@/design-system/button";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { Card } from "@/design-system/card";
import { CardTitle } from "@/design-system/ui/card";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";

type Observation = {
  reachable?: boolean;
  reason?: string;
  managed_state?: string;
  platform?: { os?: string; architecture?: string };
  cpu?: { logical_cores?: number };
  memory?: { total_bytes?: number };
  disk?: { path?: string; total_bytes?: number; free_bytes?: number };
};
type HostOverviewData = {
  id?: string;
  name?: string;
  kind?: string;
  address?: string;
  labels?: Record<string, string>;
  platform?: string;
  platform_details?: { os?: string; architecture?: string };
  desired_state?: string;
  actual_state?: string;
  readiness?: string;
  last_checked_at?: string;
  last_observed_at?: string;
  observation_age_seconds?: number;
  observation?: Observation;
  last_known_observation?: Observation;
  account?: string;
  ssh_port?: number;
  ssh_key_fingerprint?: string;
  machine_identity?: string;
};
function labelText(labels?: Record<string, string>) {
  const entries = Object.entries(labels || {})
    .filter(([key]) => key !== "description")
    .sort(([left], [right]) => left.localeCompare(right));
  return entries.length
    ? entries.map(([key, value]) => `${key}=${value}`).join(", ")
    : "none";
}
function observedText(host?: HostOverviewData | null) {
  if (!host?.last_observed_at) return "never";
  const timestamp = formatTimestamp(host.last_observed_at);
  return host.observation_age_seconds === undefined
    ? timestamp
    : `${timestamp} (${host.observation_age_seconds}s ago)`;
}
function formatTimestamp(value?: string) {
  if (!value) return "never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
function formatBytes(bytes?: number) {
  if (bytes === undefined) return "unknown";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
function diskText(observation?: Observation) {
  const disk = observation?.disk;
  if (!disk) return "unknown";
  return `${formatBytes(disk.free_bytes)} free of ${formatBytes(disk.total_bytes)}${disk.path ? ` (${disk.path})` : ""}`;
}
function observationFacts(observation?: Observation) {
  if (!observation) return "No observation recorded.";
  return (
    [
      observation.reachable === undefined
        ? ""
        : observation.reachable
          ? "reachable"
          : "unreachable",
      observation.managed_state
        ? `managed state: ${observation.managed_state}`
        : "",
      observation.platform
        ? `${observation.platform.os || "unknown"}/${observation.platform.architecture || "unknown"}`
        : "",
    ]
      .filter(Boolean)
      .join(" · ") || "No observation recorded."
  );
}
export function observationReason(observation?: Observation) {
  return (
    observation?.reason ||
    (observation?.managed_state && observation.managed_state !== "present"
      ? `managed state is ${observation.managed_state}`
      : "")
  );
}

export function HostOverview({
  host,
  editDescription,
}: {
  host: HostOverviewData;
  editDescription: () => void;
}) {
  return (
    <div className="space-y-4">
      <Card trackingId="hosts.card.description" className="p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle>
            <h2>Description</h2>
          </CardTitle>
          <Button
            trackingId="hosts.button.edit-description"
            type="button"
            variant="ghost"
            size="sm"
            onClick={editDescription}
          >
            Edit
          </Button>
        </div>
        <p>{host.labels?.description || "No description recorded."}</p>
      </Card>
      <Card trackingId="hosts.card.details" className="p-4 space-y-4">
        <CardTitle>
          <h2>Details</h2>
        </CardTitle>
        <section aria-label="Machine" className="space-y-3">
          <h3>Machine</h3>
          <KeyValueList trackingId="hosts.key-value.machine">
            <KeyValueItem label="Platform">
              <CodeText>{host.platform || "pending verification"}</CodeText>
            </KeyValueItem>
            <KeyValueItem label="Operating system">
              {host.platform_details?.os ||
                host.observation?.platform?.os ||
                "unknown"}
            </KeyValueItem>
            <KeyValueItem label="CPU">
              {host.observation?.cpu?.logical_cores ?? "unknown"} logical cores
            </KeyValueItem>
            <KeyValueItem label="Memory">
              {formatBytes(host.observation?.memory?.total_bytes)}
            </KeyValueItem>
            <KeyValueItem label="Disk">
              {diskText(host.observation)}
            </KeyValueItem>
          </KeyValueList>
        </section>
        <section aria-label="Connectivity" className="space-y-3">
          <h3>Connectivity</h3>
          <KeyValueList trackingId="hosts.key-value.connectivity">
            <KeyValueItem label="Address">
              <CodeText>{host.address || "pending verification"}</CodeText>
            </KeyValueItem>
            <KeyValueItem label="Account">
              <CodeText>{host.account || "pending verification"}</CodeText>
            </KeyValueItem>
            <KeyValueItem label="Labels">{labelText(host.labels)}</KeyValueItem>
            <KeyValueItem label="Desired state">
              {host.desired_state || "pending"}
            </KeyValueItem>
            <KeyValueItem label="Actual state">
              {host.actual_state || "pending"}
            </KeyValueItem>
            <KeyValueItem label="Current managed state">
              {host.observation?.managed_state || "unknown"}
            </KeyValueItem>
            <KeyValueItem label="Last status check">
              {host.last_checked_at ? (
                <time dateTime={host.last_checked_at}>
                  {formatTimestamp(host.last_checked_at)}
                </time>
              ) : (
                "never"
              )}
            </KeyValueItem>
            <KeyValueItem label="Last observation">
              {host.last_observed_at ? (
                <time dateTime={host.last_observed_at}>
                  {observedText(host)}
                </time>
              ) : (
                "never"
              )}
            </KeyValueItem>
            <KeyValueItem label="Status reason">
              {observationReason(host.observation) || "No failure reported."}
            </KeyValueItem>
            {host.observation?.reachable === false &&
              host.last_known_observation && (
                <KeyValueItem label="Last known state">
                  {observationFacts(host.last_known_observation)}
                </KeyValueItem>
              )}
          </KeyValueList>
        </section>
        <section aria-label="SSH identity" className="space-y-3">
          <h3>SSH identity</h3>
          <KeyValueList trackingId="hosts.key-value.identity">
            <KeyValueItem label="Machine identity">
              <CodeText>{host.machine_identity || "not recorded"}</CodeText>
            </KeyValueItem>
            <KeyValueItem label="SSH key fingerprint">
              <CodeText>{host.ssh_key_fingerprint || "not recorded"}</CodeText>
            </KeyValueItem>
          </KeyValueList>
        </section>
      </Card>
    </div>
  );
}
