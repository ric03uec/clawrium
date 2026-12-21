/**
 * @source i7n-ui/src/design-system/app-shell.tsx
 * @deps @/lib/utils, radix-ui, lucide-react
 * @tracking-component app-shell
 */
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, HTMLAttributes, ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

/*
 * Product application chrome: sidebar (brand, nav, footer actions), sticky top
 * bar, page area and footer. `navStyle` picks the sidebar look: "card" (icon
 * tile, title and subtitle) or "plain" (icon and label rows, section headings,
 * mono brand type, narrower sidebar). AppShell carries the trackingId;
 * structural parts are untracked; interactive parts (nav items, sidebar
 * actions, top-bar actions) carry their own trackingId.
 */

export interface AppShellProps extends HTMLAttributes<HTMLDivElement> {
  /** Collapse the sidebar to icons only. */
  collapsed?: boolean;
  /** Sidebar look. "card" is the default; "plain" is icon-and-label rows with section headings. */
  navStyle?: "card" | "plain";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function AppShell({ collapsed = false, navStyle = "card", className, trackingId, ...props }: AppShellProps) {
  return (
    <div
      className={cn("ds-app-shell", className)}
      data-i7n-component="app-shell"
      data-i7n-name={trackingId}
      data-nav={collapsed ? "collapsed" : "expanded"}
      data-nav-style={navStyle}
      {...props}
    />
  );
}

export function AppSidebar({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <aside className={cn("ds-app-sidebar", className)} {...props} />;
}

/** 80 px brand bar at the top of the sidebar; put a Brand inside. */
export function AppSidebarHeader({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ds-app-sidebar-header", className)} {...props} />;
}

export function AppNav({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <nav className={cn("ds-app-nav", className)} {...props} />;
}

/** Uppercase heading above a group of nav items; becomes a divider line when collapsed. */
export function AppNavSection({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ds-app-nav-section", className)} {...props} />;
}

export interface AppNavItemProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "title"> {
  icon: ReactNode;
  title: string;
  subtitle?: ReactNode;
  active?: boolean;
  /** Render the child element (e.g. a framework Link) as the item root. */
  asChild?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Sidebar entry. Card style: icon tile, title and subtitle. Plain style: icon and title on one row. Text hides when collapsed. */
export function AppNavItem({ icon, title, subtitle, active = false, asChild = false, className, trackingId, children, ...props }: AppNavItemProps) {
  const rootProps = {
    className: cn("ds-app-nav-item", className),
    "data-i7n-name": trackingId,
    "data-active": active,
    "aria-current": active ? ("page" as const) : undefined,
    title,
    ...props,
  };
  const tile = <span className="ds-app-nav-item-tile" aria-hidden>{icon}</span>;
  const text = (
    <span className="ds-app-nav-item-text">
      <span className="ds-app-nav-item-title">{title}</span>
      {subtitle && <span className="ds-app-nav-item-subtitle">{subtitle}</span>}
    </span>
  );
  if (asChild) return <Slot.Root {...rootProps}>{tile}<Slot.Slottable>{children}</Slot.Slottable>{text}</Slot.Root>;
  return <a {...rootProps}>{tile}{text}</a>;
}

export function AppSidebarFooter({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ds-app-sidebar-footer", className)} {...props} />;
}

export interface AppSidebarActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ReactNode;
  label: string;
  /** Render the child element (e.g. a link) instead of a button. */
  asChild?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Quiet full-width action in the sidebar footer (log out, collapse). Label hides when collapsed. */
export function AppSidebarAction({ icon, label, asChild = false, className, trackingId, children, type, ...props }: AppSidebarActionProps) {
  const rootProps = {
    className: cn("ds-app-sidebar-action", className),
    "data-i7n-name": trackingId,
    "aria-label": label,
    title: label,
    ...props,
  };
  const text = <span className="ds-app-sidebar-action-label">{label}</span>;
  if (asChild) return <Slot.Root {...rootProps}>{icon}<Slot.Slottable>{children}</Slot.Slottable>{text}</Slot.Root>;
  return <button type={type ?? "button"} {...rootProps}>{icon}{text}</button>;
}

export interface AppVersionProps extends HTMLAttributes<HTMLDivElement> {
  /** Links shown on one row under the version (e.g. API docs, release notes). */
  links?: ReactNode;
}

/** Small uppercase version line and related links; hidden when collapsed. */
export function AppVersion({ links, className, children, ...props }: AppVersionProps) {
  return (
    <div className={cn("ds-app-version", className)} {...props}>
      <span>{children}</span>
      {links && <span className="ds-app-version-links">{links}</span>}
    </div>
  );
}

export function AppMain({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <main className={cn("ds-app-main", className)} {...props} />;
}

export interface AppTopbarProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: ReactNode;
  /** Sub-page shown after a chevron, e.g. the active tab. */
  subtitle?: ReactNode;
  /** Right-aligned actions, usually AppTopbarAction items. */
  actions?: ReactNode;
}

export function AppTopbar({ title, subtitle, actions, className, ...props }: AppTopbarProps) {
  return (
    <header className={cn("ds-app-topbar", className)} {...props}>
      <div className="ds-app-topbar-title">
        <h1>{title}</h1>
        {subtitle && (
          <>
            <ChevronRight className="ds-app-topbar-chevron" size={14} aria-hidden />
            <span className="ds-app-topbar-subtitle">{subtitle}</span>
          </>
        )}
      </div>
      {actions && <div className="ds-app-topbar-actions">{actions}</div>}
    </header>
  );
}

export interface AppTopbarActionProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ReactNode;
  /** Accessible name and tooltip. */
  label: string;
  /** Render the child element (e.g. an external link) instead of a button. */
  asChild?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** 32 px bordered icon button in the top bar. */
export function AppTopbarAction({ icon, label, asChild = false, className, trackingId, children, type, ...props }: AppTopbarActionProps) {
  const rootProps = {
    className: cn("ds-app-topbar-action", className),
    "data-i7n-name": trackingId,
    "aria-label": label,
    title: label,
    ...props,
  };
  if (asChild) return <Slot.Root {...rootProps}>{icon}<Slot.Slottable>{children}</Slot.Slottable></Slot.Root>;
  return <button type={type ?? "button"} {...rootProps}>{icon}</button>;
}

export function AppPage({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ds-app-page", className)} {...props} />;
}

export interface AppFooterProps extends HTMLAttributes<HTMLElement> {
  /** Right-aligned links. */
  links?: ReactNode;
}

export function AppFooter({ links, className, children, ...props }: AppFooterProps) {
  return (
    <footer className={cn("ds-app-footer", className)} {...props}>
      <span>{children}</span>
      {links && <span className="ds-app-footer-links">{links}</span>}
    </footer>
  );
}
