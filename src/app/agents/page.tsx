import { PlaceholderPage } from "@/app/_components/placeholder-page";
import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
export default function AgentsPage() {
  return (
    <PlaceholderPage title="Agents" route="/agents">
      <PageHeader
        trackingId="preview.page-header.agents"
        eyebrow="Preview"
        title="Agents"
        description="This visual surface has no fleet or account actions."
      />
      <Card trackingId="preview.card.agents">
        <Callout
          trackingId="preview.callout.agents"
          title="Visual reference only"
        >
          This milestone provides navigation and visual reference only; fleet
          management is out of scope.
        </Callout>
      </Card>
    </PlaceholderPage>
  );
}
