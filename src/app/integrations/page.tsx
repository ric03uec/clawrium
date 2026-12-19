import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function IntegrationsPage() {
  return (
    <PlaceholderPage title="Integrations" route="/integrations">
      <PageHeader
        trackingId="preview.page-header.integrations"
        eyebrow="Coming soon"
        title="Integrations"
        description="Integration management is not available yet."
      />
      <Card trackingId="preview.card.integrations">
        <Callout
          trackingId="preview.callout.integrations"
          title="Not available yet"
        >
          Integration management is not available yet.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
