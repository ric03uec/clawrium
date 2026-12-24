/**
 * @source i7n-ui/src/design-system/plan-card.tsx
 * @deps @/lib/utils, lucide-react, ./card, ./badge, ./button
 * @tracking-component plan-card
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge, type BadgeProps } from "./badge";
import { Button, type ButtonProps } from "./button";
import { Card } from "./card";

export interface PlanCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "children" | "title"> {
  name: ReactNode;
  badge?: ReactNode;
  badgeTone?: BadgeProps["tone"];
  price: ReactNode;
  audience: ReactNode;
  features: readonly ReactNode[];
  actionLabel: ReactNode;
  actionProps?: Omit<ButtonProps, "children" | "trackingId">;
  current?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}
/** Pricing-style plan summary with included features and a bottom-aligned action. */
export function PlanCard({ name, badge, badgeTone = "signal", price, audience, features, actionLabel, actionProps, current = false, className, trackingId, ...props }: PlanCardProps) {
  return (
    <Card variant={current ? "glow" : "flat"} className={cn("ds-plan-card", className)} data-i7n-component="plan-card" data-i7n-name={trackingId} data-current={current} trackingId={trackingId} {...props}>
      <div className="ds-plan-card-heading">
        <h3>{name}</h3>
        {badge && <Badge tone={badgeTone} trackingId={`${trackingId}.badge`}>{badge}</Badge>}
      </div>
      <p className="ds-plan-card-price">{price}</p>
      <p className="ds-plan-card-audience">{audience}</p>
      <div className="ds-plan-card-divider" />
      <ul className="ds-plan-card-features">
        {features.map((feature, index) => <li key={index}><Check size={16} aria-hidden />{feature}</li>)}
      </ul>
      <div className="ds-plan-card-action">
        <Button trackingId={`${trackingId}.action`} {...actionProps}>{actionLabel}</Button>
      </div>
    </Card>
  );
}

