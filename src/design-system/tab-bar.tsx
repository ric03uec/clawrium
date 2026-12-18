/**
 * @source i7n-ui/src/design-system/tab-bar.tsx
 * @deps @/lib/utils
 * @tracking-component tab-bar
 */
"use client";

import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface TabBarProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  tabs: { id: string; label: ReactNode }[];
  value: string;
  onValueChange: (id: string) => void;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function TabBar({ tabs, value, onValueChange, className, trackingId, ...props }: TabBarProps) {
  return (
    <div
      className={cn("ds-tab-bar", className)}
      role="tablist"
      data-i7n-component="tab-bar"
      data-i7n-name={trackingId}
      {...props}
    >
      {tabs.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          className="ds-tab-btn"
          data-active={value === id}
          data-i7n-name={`${trackingId}.tab.${id}`}
          aria-selected={value === id}
          onClick={() => onValueChange(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
