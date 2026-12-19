import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function HostsPage() {
  return (
    <PlaceholderPage title="Hosts" route="/hosts">
      <PageHeader
        trackingId="preview.page-header.hosts"
        eyebrow="Coming soon"
        title="Hosts"
        description="Host management is not available yet."
      />
      <Card trackingId="preview.card.hosts">
        <Callout
          trackingId="preview.callout.hosts"
          title="Not available yet"
        >
          Host management is not available yet.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
