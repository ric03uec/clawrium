/**
 * @source i7n-ui/src/design-system/plan-card-grid.tsx
 * @deps @/lib/utils
 * @tracking-component plan-card-grid
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface PlanCardGridProps extends HTMLAttributes<HTMLDivElement> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Equal-width plan cards that stack below 960 px. */
export function PlanCardGrid({ className, trackingId, ...props }: PlanCardGridProps) {
  return <div className={cn("ds-plan-card-grid", className)} data-i7n-component="plan-card-grid" data-i7n-name={trackingId} {...props} />;
}
