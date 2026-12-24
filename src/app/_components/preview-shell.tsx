"use client";
/* eslint-disable @next/next/no-img-element */

import { PendingIcon } from "@/app/_components/design-system-pending/icon";
import { Crumbs, footerLinks, TopbarLinks } from "@/app/_components/design-system-pending/frame";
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

const dashboard = "/dashboard";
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
  active,
  className,
  children,
}: {
  // The section, shown after Home in the top bar.
  title: string;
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
        active === "/integrations" ||
        active === "/dashboard" ||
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
            asChild
            title="Clawrium"
            subtitle="Agent fleet manager"
            logo={<img src="/clawrium-logo.png" alt="" />}
            trackingId="preview.brand.sidebar"
          >
            <a href={dashboard} />
          </Brand>
        </AppSidebarHeader>
        <AppNav>
          <AppNavItem
            href="/sandboxes"
            icon={<PendingIcon name="box" size={17} trackingId="preview.icon.sandboxes" />}
            title="Sandboxes"
            active={active === "/sandboxes"}
            trackingId="preview.nav.sandboxes"
          />
          <AppNavItem
            href="/agents"
            icon={<PendingIcon name="bot" size={17} trackingId="preview.icon.agents" />}
            title="Agents"
            active={active === "/agents"}
            trackingId="preview.nav.agents"
          />
          <AppNavItem
            href="/hosts"
            icon={<PendingIcon name="server" size={17} trackingId="preview.icon.hosts" />}
            title="Hosts"
            active={active === "/hosts"}
            trackingId="preview.nav.hosts"
          />
          <AppNavSection>Configuration</AppNavSection>
          <AppNavItem
            href="/providers"
            icon={<Icon name="sparkles" size={17} trackingId="preview.icon.providers" />}
            title="Providers"
            active={active === "/providers"}
            trackingId="preview.nav.providers"
          />
          {/* Not built yet: named, marked, and with nothing to open. */}
          <AppNavItem
            asChild
            icon={<PendingIcon name="key-round" size={17} trackingId="preview.icon.integrations" />}
            title="Integrations"
            aria-disabled="true"
            trackingId="preview.nav.integrations"
          >
            <span className="nav-later" title="Integrations - later">
              <span className="nav-later-mark">later</span>
            </span>
          </AppNavItem>
        </AppNav>
        <AppSidebarFooter>
          <AppSidebarAction
            asChild
            icon={
              <PendingIcon name="settings" size={17} trackingId="preview.icon.settings" />
            }
            label="Settings"
            trackingId="preview.sidebar.settings"
          >
            <a href="/settings" />
          </AppSidebarAction>
          <AppSidebarAction
            asChild
            icon={<PendingIcon name="github" size={17} trackingId="preview.icon.github" />}
            label="GitHub"
            trackingId="preview.sidebar.github"
          >
            <a
              href="https://github.com/ric03uec/clawrium"
              target="_blank"
              rel="noreferrer noopener"
            />
          </AppSidebarAction>
          <AppSidebarAction
            icon={<PendingIcon name={collapsed ? "panel-left-open" : "panel-left-close"} size={17} trackingId="preview.icon.collapse" />}
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            onClick={toggleSidebar}
            trackingId="preview.sidebar.collapse"
          />
          <AppSidebarAction
            icon={<PendingIcon name="log-out" size={17} trackingId="app.icon.logout" />}
            label={signingOut ? "Signing out…" : "Sign out"}
            onClick={signOut}
            disabled={signingOut}
            trackingId="app.sidebar.logout"
          />
          <AppVersion>v{releaseVersion}</AppVersion>
        </AppSidebarFooter>
      </AppSidebar>
      <AppMain>
        <AppTopbar title={<Crumbs section={title} />} actions={<TopbarLinks />} />
        <AppPage>{children}</AppPage>
        {signOutError && <p role="alert">{signOutError}</p>}
        <AppFooter links={footerLinks}>
          <strong>Clawrium</strong> — agent fleet manager
        </AppFooter>
      </AppMain>
    </AppShell>
  );
}
