import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import { osName } from "./os-name";
import { formatTime } from "@/app/_components/time";
import { Button } from "@/design-system/button";
import { CodeText } from "@/app/_components/design-system-pending/code-text";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";
import { KeyValueItem, KeyValueList } from "@/design-system/key-value-list";

type Observation = {
  reachable?: boolean;
  reason?: string;
  managed_state?: string;
  platform?: { os?: string; architecture?: string; version?: string };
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
  created_at?: string;
  updated_at?: string;
  last_checked_at?: string;
  observation?: Observation;
  last_known_observation?: Observation;
  account?: string;
};
export function labelText(labels?: Record<string, string>) {
  const entries = Object.entries(labels || {})
    .filter(([key]) => key !== "description")
    .sort(([left], [right]) => left.localeCompare(right));
  return entries.length
    ? entries.map(([key, value]) => `${key}=${value}`).join(", ")
    : "none";
}
const notChecked = "Not checked yet";
function formatBytes(bytes?: number) {
  if (bytes === undefined) return notChecked;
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
  if (!disk) return notChecked;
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
  const problem = observationReason(host.observation);
  return (
    <div className="space-y-4">
      <Card trackingId="hosts.card.description" className="bg-secondary! p-4 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Eyebrow trackingId="hosts.eyebrow.description" tone="muted">
            Description
          </Eyebrow>
          <Button
            trackingId="hosts.button.edit-description"
            type="button"
            variant="ghost"
            size="sm"
            icon={<PendingIcon name="pencil" size={16} trackingId="hosts.icon.edit" />}
            onClick={editDescription}
          >
            Edit
          </Button>
        </div>
        <p className={host.labels?.description ? undefined : "text-muted-foreground"}>
          {host.labels?.description || "No description recorded."}
        </p>
      </Card>
      <Card trackingId="hosts.card.details" className="p-4 space-y-3">
        <Eyebrow trackingId="hosts.eyebrow.details" tone="muted">
          Details
        </Eyebrow>
        <KeyValueList trackingId="hosts.key-value.details">
          {problem && <KeyValueItem label="Status reason">{problem}</KeyValueItem>}
          {host.observation?.reachable === false && host.last_known_observation && (
            <KeyValueItem label="Last known state">
              {observationFacts(host.last_known_observation)}
            </KeyValueItem>
          )}
          <KeyValueItem label="Address">
            <CodeText>{host.address || "pending verification"}</CodeText>
          </KeyValueItem>
          <KeyValueItem label="User">
            <CodeText>{host.account || "pending verification"}</CodeText>
          </KeyValueItem>
          <KeyValueItem label="Platform">
            <CodeText>{host.platform || "pending verification"}</CodeText>
          </KeyValueItem>
          <KeyValueItem label="Operating system">
            {osName(host.observation?.platform?.os || host.platform_details?.os, host.observation?.platform?.version) || "Not checked yet"}
          </KeyValueItem>
          <KeyValueItem label="CPU">
            {host.observation?.cpu?.logical_cores === undefined
              ? notChecked
              : `${host.observation.cpu.logical_cores} logical cores`}
          </KeyValueItem>
          <KeyValueItem label="Memory">
            {formatBytes(host.observation?.memory?.total_bytes)}
          </KeyValueItem>
          <KeyValueItem label="Disk">{diskText(host.observation)}</KeyValueItem>
          <KeyValueItem label="Last status check">{formatTime(host.last_checked_at)}</KeyValueItem>
          <KeyValueItem label="Created">{formatTime(host.created_at, "unknown")}</KeyValueItem>
          <KeyValueItem label="Updated">{formatTime(host.updated_at, "unknown")}</KeyValueItem>
          <KeyValueItem label="Labels">{labelText(host.labels)}</KeyValueItem>
        </KeyValueList>
      </Card>
    </div>
  );
}
