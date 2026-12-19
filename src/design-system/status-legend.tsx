/**
 * @source i7n-ui/src/design-system/status-legend.tsx
 * @deps @/lib/utils, ./status-light
 * @tracking-component status-legend
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { StatusLight, type StatusLightTone } from "./status-light";

export interface StatusLegendProps extends HTMLAttributes<HTMLDivElement> {
  items: { tone: StatusLightTone; label: string }[];
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function StatusLegend({ items, className, trackingId, ...props }: StatusLegendProps) {
  return (
    <div
      className={cn("ds-status-legend", className)}
      data-i7n-component="status-legend"
      data-i7n-name={trackingId}
      {...props}
    >
      {items.map(({ tone, label }) => (
        <span key={label}>
          <StatusLight trackingId={`${trackingId}.item.${tone}`} tone={tone} />
          {label}
        </span>
      ))}
    </div>
  );
}
