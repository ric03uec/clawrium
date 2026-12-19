import { Callout } from "@/design-system/callout";
import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { PreviewShell } from "./preview-shell";

export function PlaceholderPage({ title, route }: { title: string; route: string }) {
  const purpose = route.slice(1);
  return <PreviewShell title={title} subtitle="Preview" active={route}><PageHeader trackingId={`preview.page-header.${purpose}`} eyebrow="Preview" title={title} description="This visual surface has no fleet or account actions." /><Card trackingId={`preview.card.${purpose}`}><Callout trackingId={`preview.callout.${purpose}`} title="Visual reference only">Server-backed {purpose} functionality is intentionally deferred to #1098.</Callout></Card></PreviewShell>;
}
