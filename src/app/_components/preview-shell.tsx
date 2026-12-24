"use client";
/* eslint-disable @next/next/no-img-element */

import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import type { ReactNode } from "react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AppFooter,
  AppMain,
  AppNav,
  AppNavItem,
  AppNavSection,
  AppPage,
  AppShell,
  AppSidebar,
  AppSidebarAction,
  AppSidebarFooter,
  AppSidebarHeader,
  AppTopbar,
  AppVersion,
} from "@/design-system/app-shell";
import { Brand } from "@/design-system/brand";
import { Icon } from "@/design-system/icon";
import { releaseVersion } from "@/lib/release";

const narrowScreen = "(max-width: 640px)";
function subscribeToWidth(notify: () => void) {
  const media = window.matchMedia?.(narrowScreen);
  media?.addEventListener("change", notify);
  return () => media?.removeEventListener("change", notify);
}
function readCompactPreference() {
  const preference = window.localStorage.getItem("clawrium.sidebar.collapsed");
  return preference === null ? undefined : preference === "true";
}
export function PreviewShell({
  title,
  subtitle,
  active,
  className,
  children,
}: {
  title: string;
  subtitle: string;
  active?: string;
  className?: string;
  children: ReactNode;
}) {
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const narrow = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia?.(narrowScreen).matches ?? false,
    () => false,
  );
  const stored = useSyncExternalStore(
    subscribeToWidth,
    readCompactPreference,
    () => undefined,
  );
  const [preference, setPreference] = useState<boolean>();
  const collapsed =
    preference ??
    stored ??
    (narrow &&
      (active === "/agents" ||
        active === "/hosts" ||
        active === "/sandboxes" ||
        active === "/providers" ||
        active === "/settings"));
  const signingOutRef = useRef(false);
  useEffect(() => {
    const verifySession = () => {
      fetch("/api/auth/session", {
        credentials: "same-origin",
        cache: "no-store",
      })
        .then((response) => {
          if (!response.ok) window.location.replace("/sign-in");
        })
        .catch(() => window.location.replace("/sign-in"));
    };
    verifySession();
    window.addEventListener("pageshow", verifySession);
    return () => window.removeEventListener("pageshow", verifySession);
  }, []);
  function toggleSidebar() {
    const next = !collapsed;
    setPreference(next);
    window.localStorage.setItem("clawrium.sidebar.collapsed", String(next));
  }
  async function signOut() {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    setSignOutError("");
    try {
      const response = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) throw new Error("Sign out failed.");
      window.location.replace("/sign-in");
    } catch {
      setSignOutError("Unable to sign out. Please try again.");
    } finally {
      setSigningOut(false);
      signingOutRef.current = false;
    }
  }
  return (
    <AppShell
      className={className}
      collapsed={collapsed}
      navStyle="plain"
      trackingId="preview.app-shell.root"
    >
      <AppSidebar>
        <AppSidebarHeader>
          <Brand
            title="Clawrium"
            subtitle="Agent fleet manager"
            logo={<img src="/clawrium-logo.png" alt="" />}
            trackingId="preview.brand.sidebar"
          />
        </AppSidebarHeader>
        <AppNav>
          <AppNavItem
            href="/sandboxes"
            icon={<Icon name="layers" trackingId="preview.icon.sandboxes" />}
            title="Sandboxes"
            active={active === "/sandboxes"}
            trackingId="preview.nav.sandboxes"
          />
          <AppNavItem
            href="/agents"
            icon={<Icon name="zap" trackingId="preview.icon.agents" />}
            title="Agents"
            active={active === "/agents"}
            trackingId="preview.nav.agents"
          />
          <AppNavItem
            href="/hosts"
            icon={<Icon name="activity" trackingId="preview.icon.hosts" />}
            title="Hosts"
            active={active === "/hosts"}
            trackingId="preview.nav.hosts"
          />
          <AppNavSection>Configuration</AppNavSection>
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
            icon={
              <PendingIcon name="settings" trackingId="preview.icon.settings" />
            }
            label="Settings"
            trackingId="preview.sidebar.settings"
          >
            <a href="/settings" />
          </AppSidebarAction>
          <AppSidebarAction
            asChild
            icon={<Icon name="code" trackingId="preview.icon.github" />}
            label="GitHub"
            trackingId="preview.sidebar.github"
          >
            <a
              href="https://github.com/ric03uec/clawrium"
              target="_blank"
              rel="noreferrer"
            />
          </AppSidebarAction>
          <AppSidebarAction
            icon={
              <Icon name="chevrons-right" trackingId="preview.icon.collapse" />
            }
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={toggleSidebar}
            trackingId="preview.sidebar.collapse"
          />
          <AppVersion>v{releaseVersion}</AppVersion>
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
        <AppFooter>Clawrium administration</AppFooter>
      </AppMain>
    </AppShell>
  );
}
