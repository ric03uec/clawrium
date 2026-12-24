/**
 * @source i7n-ui/src/design-system/chip.tsx
 * @deps @/lib/utils
 * @tracking-component chip
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface ChipProps extends HTMLAttributes<HTMLSpanElement> {
  /** Status/state the chip represents; drives color via data-state. */
  state: string;
  /** Visible content. Defaults to the state string. */
  label?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Status pill used for review/revision/workspace/etc. status visualization.
 *  Purely presentational; wrap in a Link if interactivity is required. */
export function Chip({ state, label, className, trackingId, ...props }: ChipProps) {
  return (
    <span
      className={cn("ds-chip", className)}
      data-i7n-component="chip"
      data-i7n-name={trackingId}
      data-state={state}
      {...props}
    >
      {label ?? state}
    </span>
  );
}
