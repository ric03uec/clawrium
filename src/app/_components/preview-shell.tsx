import type { ReactNode } from "react";
import {
  AppFooter,
  AppMain,
  AppNav,
  AppNavItem,
  AppPage,
  AppShell,
  AppSidebar,
  AppSidebarAction,
  AppSidebarFooter,
  AppSidebarHeader,
  AppTopbar,
} from "@/design-system/app-shell";
import { Brand } from "@/design-system/brand";
import { Icon } from "@/design-system/icon";

export function PreviewShell({
  title,
  subtitle,
  active,
  children,
}: {
  title: string;
  subtitle: string;
  active?: string;
  children: ReactNode;
}) {
  return (
    <AppShell trackingId="preview.app-shell.root">
      <AppSidebar>
        <AppSidebarHeader>
          <Brand
            title="Clawrium"
            subtitle="GUI preview"
            trackingId="preview.brand.sidebar"
          />
        </AppSidebarHeader>
        <AppNav>
          <AppNavItem
            href="/hosts"
            icon={<Icon name="activity" trackingId="preview.icon.hosts" />}
            title="Hosts"
            active={active === "/hosts"}
            trackingId="preview.nav.hosts"
          />
          <AppNavItem
            href="/agents"
            icon={<Icon name="layers" trackingId="preview.icon.agents" />}
            title="Agents"
            active={active === "/agents"}
            trackingId="preview.nav.agents"
          />
          <AppNavItem
            href="/providers"
            icon={<Icon name="cpu" trackingId="preview.icon.providers" />}
            title="Providers"
            active={active === "/providers"}
            trackingId="preview.nav.providers"
          />
          <AppNavItem
            href="/integrations"
            icon={
              <Icon name="sparkles" trackingId="preview.icon.integrations" />
            }
            title="Integrations"
            active={active === "/integrations"}
            trackingId="preview.nav.integrations"
          />
        </AppNav>
        <AppSidebarFooter>
          <AppSidebarAction
            asChild
            icon={<Icon name="lock" trackingId="preview.icon.settings" />}
            label="Settings"
            trackingId="preview.sidebar.settings"
          >
            <a href="/settings" />
          </AppSidebarAction>
        </AppSidebarFooter>
      </AppSidebar>
      <AppMain>
        <AppTopbar title={title} subtitle={subtitle} />
        <AppPage>{children}</AppPage>
        <AppFooter>Clawrium GUI reference preview</AppFooter>
      </AppMain>
    </AppShell>
  );
}
