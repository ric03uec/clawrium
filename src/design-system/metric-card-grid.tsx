/**
 * @source i7n-ui/src/design-system/metric-card-grid.tsx
 * @deps @/lib/utils
 * @tracking-component metric-card-grid
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface MetricCardGridProps extends HTMLAttributes<HTMLDivElement> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function MetricCardGrid({ className, trackingId, ...props }: MetricCardGridProps) {
  return <div className={cn("ds-metric-card-grid", className)} data-i7n-component="metric-card-grid" data-i7n-name={trackingId} {...props} />;
}
