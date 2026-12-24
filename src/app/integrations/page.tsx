import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { PageHeader } from "@/design-system/page-header";
export default function IntegrationsPage() {
  return (
    <PlaceholderPage title="Integrations" route="/integrations">
      <PageHeader
        trackingId="preview.page-header.integrations"
        eyebrow="Later"
        title="Integrations"
        description="Integrations come later."
      />
    </PlaceholderPage>
  );
}
