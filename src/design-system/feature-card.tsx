/**
 * @source i7n-ui/src/design-system/feature-card.tsx
 * @deps ./card
 * @tracking-component feature-card
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Card } from "./card";

export interface FeatureCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  icon?: ReactNode;
  title: ReactNode;
  gradient?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function FeatureCard({ icon, title, gradient = true, children, className, trackingId, ...props }: FeatureCardProps) {
  return (
    <Card
      variant={gradient ? "gradient" : "flat"}
      className={className}
      data-i7n-component="feature-card"
      data-i7n-name={trackingId}
      trackingId={trackingId}
      {...props}
    >
      <div className="ds-feature-icon">{icon}</div>
      <h3 className="ds-feature-title">{title}</h3>
      <p className="ds-feature-description">{children}</p>
    </Card>
  );
}
