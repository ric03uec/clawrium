import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function HostsPage() {
  return (
    <PlaceholderPage title="Hosts" route="/hosts">
      <PageHeader
        trackingId="preview.page-header.hosts"
        eyebrow="Preview"
        title="Hosts"
        description="This visual surface has no fleet or account actions."
      />
      <Card trackingId="preview.card.hosts">
        <Callout
          trackingId="preview.callout.hosts"
          title="Visual reference only"
        >
          This milestone provides navigation and visual reference only; fleet
          management is out of scope.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
