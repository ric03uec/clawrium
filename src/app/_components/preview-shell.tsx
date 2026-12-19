import type { ReactNode } from "react";
import { AppFooter, AppMain, AppNav, AppNavItem, AppPage, AppShell, AppSidebar, AppSidebarAction, AppSidebarFooter, AppSidebarHeader, AppTopbar } from "@/design-system/app-shell";
import { Brand } from "@/design-system/brand";
import { Icon } from "@/design-system/icon";

const navigation = [["Hosts", "/hosts", "activity"], ["Agents", "/agents", "layers"], ["Providers", "/providers", "cpu"], ["Integrations", "/integrations", "sparkles"]] as const;

export function PreviewShell({ title, subtitle, active, children }: { title: string; subtitle: string; active?: string; children: ReactNode }) {
  return <AppShell trackingId="preview.app-shell.root"><AppSidebar><AppSidebarHeader><Brand title="Clawrium" subtitle="GUI preview" trackingId="preview.brand.sidebar" /></AppSidebarHeader><AppNav>{navigation.map(([label, href, icon]) => <AppNavItem key={href} href={href} icon={<Icon name={icon} trackingId={`preview.icon.${label.toLowerCase()}`} />} title={label} active={active === href} trackingId={`preview.nav.${label.toLowerCase()}`} />)}</AppNav><AppSidebarFooter><AppSidebarAction asChild icon={<Icon name="lock" trackingId="preview.icon.settings" />} label="Settings" trackingId="preview.sidebar.settings"><a href="/settings" /></AppSidebarAction></AppSidebarFooter></AppSidebar><AppMain><AppTopbar title={title} subtitle={subtitle} /><AppPage>{children}</AppPage><AppFooter>Clawrium GUI reference preview</AppFooter></AppMain></AppShell>;
}
