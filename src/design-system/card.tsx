/**
 * @source i7n-ui/src/design-system/card.tsx
 * @deps @/lib/utils, @/design-system/ui/card
 * @tracking-component card
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { Card as ShadcnCard } from "./ui/card";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "flat" | "plain" | "raised" | "gradient" | "glow";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Card({ variant = "flat", className, trackingId, ...props }: CardProps) {
  return (
    <ShadcnCard
      className={cn("ds-card gap-0", className)}
      data-i7n-component="card"
      data-i7n-name={trackingId}
      data-variant={variant}
      trackingId={trackingId}
      {...props}
    />
  );
}
