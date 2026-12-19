import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function ProvidersPage() {
  return (
    <PlaceholderPage title="Providers" route="/providers">
      <PageHeader
        trackingId="preview.page-header.providers"
        eyebrow="Preview"
        title="Providers"
        description="This visual surface has no fleet or account actions."
      />
      <Card trackingId="preview.card.providers">
        <Callout
          trackingId="preview.callout.providers"
          title="Visual reference only"
        >
          This milestone provides navigation and visual reference only; fleet
          management is out of scope.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
