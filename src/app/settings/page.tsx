import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { PreviewShell } from "@/app/_components/preview-shell";
export default function SettingsPreview() {
  return (
    <PreviewShell title="Settings" subtitle="Preview">
      <PageHeader
        trackingId="settings.page-header.root"
        eyebrow="Preview"
        title="Settings"
        description="Server-backed settings are intentionally deferred to #1098."
      />
      <Card trackingId="settings.card.root">
        <Callout
          trackingId="settings.callout.notice"
          title="Visual reference only"
        >
          No account-management or password action is wired on this route.
        </Callout>
      </Card>
    </PreviewShell>
  );
}
