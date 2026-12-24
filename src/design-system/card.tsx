/**
 * @source i7n-ui/src/design-system/card.tsx
 * @deps @/lib/utils, @/design-system/ui/card
 * @tracking-component card
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Card as ShadcnCard, CardFooter } from "./ui/card";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: "flat" | "plain" | "raised" | "gradient" | "glow";
  /** Footer actions. */
  footer?: ReactNode;
  /** Optional muted note rendered after footer actions. */
  footerNote?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Card({ variant = "flat", className, trackingId, footer, footerNote, children, ...props }: CardProps) {
  return (
    <ShadcnCard
      className={cn("ds-card gap-0", className)}
      data-i7n-component="card"
      data-i7n-name={trackingId}
      data-variant={variant}
      trackingId={trackingId}
      {...props}
    >
      {children}
      {(footer || footerNote) && <CardFooter className="ds-card-footer" actions={footer} note={footerNote} />}
    </ShadcnCard>
  );
}
