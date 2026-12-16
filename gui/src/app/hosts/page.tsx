import { Suspense } from "react";
import { PageHeader } from "@/design-system";
import { HostsView } from "@/components/hosts";

export default function HostsPage() {
  return (
    <div className="space-y-6">
      <PageHeader
        trackingId="hosts.page.header"
        eyebrow="Fleet"
        title="Hosts"
        description="Machines in your agent fleet"
      />
      <Suspense fallback={<div className="text-muted">Loading...</div>}>
        <HostsView />
      </Suspense>
    </div>
  );
}
