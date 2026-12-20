/**
 * @source i7n-ui/src/design-system/badge.tsx
 * @deps @/lib/utils, @/design-system/ui/badge
 * @tracking-component badge
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Badge as ShadcnBadge } from "./ui/badge";

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: "signal" | "solution" | "problem" | "accent" | "neutral" | "attention";
  icon?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Badge({ tone = "signal", icon, children, className, trackingId, ...props }: BadgeProps) {
  return (
    <ShadcnBadge
      variant={tone === "problem" ? "destructive" : "outline"}
      className={cn("ds-badge", className)}
      data-i7n-component="badge"
      data-i7n-name={trackingId}
      data-tone={tone}
      trackingId={trackingId}
      {...props}
    >
      {icon}{children}
    </ShadcnBadge>
  );
}
