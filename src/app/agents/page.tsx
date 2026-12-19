import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function AgentsPage() {
  return (
    <PlaceholderPage title="Agents" route="/agents">
      <PageHeader
        trackingId="preview.page-header.agents"
        eyebrow="Coming soon"
        title="Agents"
        description="Agent management is not available yet."
      />
      <Card trackingId="preview.card.agents">
        <Callout
          trackingId="preview.callout.agents"
          title="Not available yet"
        >
          Agent management is not available yet.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
