import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function ProvidersPage() {
  return (
    <PlaceholderPage title="Providers" route="/providers">
      <PageHeader
        trackingId="preview.page-header.providers"
        eyebrow="Coming soon"
        title="Providers"
        description="Provider management is not available yet."
      />
      <Card trackingId="preview.card.providers">
        <Callout
          trackingId="preview.callout.providers"
          title="Not available yet"
        >
          Provider management is not available yet.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
