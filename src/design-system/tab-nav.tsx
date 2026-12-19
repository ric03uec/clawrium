/**
 * @source i7n-ui/src/design-system/tab-nav.tsx
 * @deps @/lib/utils, radix-ui
 * @tracking-component tab-nav
 */
import type { AnchorHTMLAttributes, HTMLAttributes } from "react";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

export interface TabNavProps extends HTMLAttributes<HTMLElement> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Route-level tab bar: same look as TabBar, but each tab is a link to a page. */
export function TabNav({ className, trackingId, ...props }: TabNavProps) {
  return (
    <nav
      className={cn("ds-tab-bar", className)}
      data-i7n-component="tab-nav"
      data-i7n-name={trackingId}
      {...props}
    />
  );
}

export interface TabNavItemProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  active?: boolean;
  /** Render the child element (e.g. a framework Link) instead of a plain anchor. */
  asChild?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function TabNavItem({ active = false, asChild = false, className, trackingId, ...props }: TabNavItemProps) {
  const Comp = asChild ? Slot.Root : "a";
  return (
    <Comp
      className={cn("ds-tab-btn", className)}
      data-i7n-name={trackingId}
      data-active={active}
      aria-current={active ? "page" : undefined}
      {...props}
    />
  );
}
