import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function IntegrationsPage() {
  return (
    <PlaceholderPage title="Integrations" route="/integrations">
      <PageHeader
        trackingId="preview.page-header.integrations"
        eyebrow="Preview"
        title="Integrations"
        description="This visual surface has no fleet or account actions."
      />
      <Card trackingId="preview.card.integrations">
        <Callout
          trackingId="preview.callout.integrations"
          title="Visual reference only"
        >
          This milestone provides navigation and visual reference only; fleet
          management is out of scope.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
