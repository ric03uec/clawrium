"use client";

import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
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
import { releaseVersion } from "@/lib/release";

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
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const signingOutRef = useRef(false);
  useEffect(() => {
    const verifySession = () => {
      fetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" })
        .then((response) => { if (!response.ok) window.location.replace("/sign-in"); })
        .catch(() => window.location.replace("/sign-in"));
    };
    verifySession();
    window.addEventListener("pageshow", verifySession);
    return () => window.removeEventListener("pageshow", verifySession);
  }, []);
  async function signOut() {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    setSignOutError("");
    try {
      const response = await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error("Sign out failed.");
      window.location.replace("/sign-in");
    } catch {
      setSignOutError("Unable to sign out. Please try again.");
    } finally {
      setSigningOut(false); signingOutRef.current = false;
    }
  }
  return (
    <AppShell trackingId="preview.app-shell.root">
      <AppSidebar>
        <AppSidebarHeader>
          <Brand
            title="Clawrium"
            subtitle="Administration"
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
          <AppSidebarAction
            icon={<Icon name="arrow-right" trackingId="app.icon.logout" />}
            label={signingOut ? "Signing out…" : "Sign out"}
            onClick={signOut}
            disabled={signingOut}
            trackingId="app.sidebar.logout"
          />
        </AppSidebarFooter>
      </AppSidebar>
      <AppMain>
        <AppTopbar title={title} subtitle={subtitle} />
        <AppPage>{children}</AppPage>
        {signOutError && <p role="alert">{signOutError}</p>}
        <AppFooter>Clawrium administration · {releaseVersion}</AppFooter>
      </AppMain>
    </AppShell>
  );
}
