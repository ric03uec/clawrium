// The picker that installs a sandbox on a ready host, on its Hosts tab and in
// the create flow.
import { PickerDialog } from "@/design-system/picker-dialog";
import { printable } from "@/lib/printable";

export type ReadyHost = { name: string; display_name?: string; address?: string; readiness?: string };

export const readyHosts = (hosts: ReadyHost[], installed: { name: string }[]) =>
  hosts.filter((host) => host.readiness === "ready" && host.name && !installed.some((each) => each.name === host.name));

export function InstallPicker({
  sandbox,
  hosts,
  open,
  onOpenChange,
  onPick,
  pending,
  error,
}: {
  sandbox: { name: string; max_install_count: number; hosts: { name: string }[] };
  hosts: ReadyHost[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (host: string) => void;
  pending: boolean;
  error: string;
}) {
  const atLimit = sandbox.hosts.length >= sandbox.max_install_count;
  const limit = `Max install count reached: ${sandbox.hosts.length} of ${sandbox.max_install_count}.`;
  return (
    <PickerDialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Install ${printable(sandbox.name)} on a host`}
      searchPlaceholder="Search hosts by name or address…"
      description={atLimit ? limit : "Installing creates the sandbox's user on the host, installs its agents and tests each agent's model."}
      items={(atLimit ? [] : readyHosts(hosts, sandbox.hosts)).map((host) => ({
        id: host.name,
        label: printable(host.display_name || host.name),
        detail: [host.address, host.readiness].filter(Boolean).join(" · "),
      }))}
      onPick={onPick}
      confirmLabel="Install"
      emptyMessage={atLimit ? limit : "No ready hosts are available for this sandbox."}
      pending={pending}
      error={error}
      trackingId="sandboxes.install.picker"
    />
  );
}
