/**
 * @source i7n-ui/src/design-system/key-value-list.tsx
 * @deps @/lib/utils
 * @tracking-component key-value-list
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface KeyValueListProps extends HTMLAttributes<HTMLDListElement> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Read-only list of labelled values, e.g. a profile. Compose with KeyValueItem. */
export function KeyValueList({ className, trackingId, ...props }: KeyValueListProps) {
  return (
    <dl
      className={cn("ds-kv-list", className)}
      data-i7n-component="key-value-list"
      data-i7n-name={trackingId}
      {...props}
    />
  );
}

export interface KeyValueItemProps extends HTMLAttributes<HTMLDivElement> {
  label: ReactNode;
}

/** One row: label and read-only value. Structural: tracked through its list. */
export function KeyValueItem({ label, className, children, ...props }: KeyValueItemProps) {
  return (
    <div className={cn("ds-kv-item", className)} {...props}>
      <dt className="ds-kv-label">{label}</dt>
      <dd className="ds-kv-value">{children}</dd>
    </div>
  );
}
