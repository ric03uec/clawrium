import { Card } from "@/design-system/card";
import { PageHeader } from "@/design-system/page-header";
import { Callout } from "@/design-system/callout";
export default function SettingsPreview() { return <main><PageHeader trackingId="settings.header" eyebrow="Preview" title="Settings" description="Server-backed settings are intentionally deferred to #1098."/><Card trackingId="settings.card"><Callout trackingId="settings.callout" title="Visual reference only">No account-management or password action is wired on this route.</Callout></Card></main>; }
