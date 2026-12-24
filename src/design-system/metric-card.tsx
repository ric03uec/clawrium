/**
 * @source i7n-ui/src/design-system/metric-card.tsx
 * @deps @/lib/utils, ./card, ./metric-card-help
 * @tracking-component metric-card
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Card } from "./card";
import { MetricCardHelp } from "./metric-card-help";

export interface MetricCardProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  value: ReactNode;
  detail?: ReactNode;
  /** `"title"` makes the title the most prominent line, with the value after it. Defaults to `"value"`. */
  emphasis?: "value" | "title";
  /** Optional explanation. Adds a question-mark button beside the title that shows or hides this text inside the card. */
  help?: ReactNode;
  /** Accessible name of the help button. */
  helpLabel?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function MetricCard({ title, value, detail, emphasis = "value", help, helpLabel = "About this metric", className, trackingId, ...props }: MetricCardProps) {
  const body = <>
    <div className="ds-metric-card-value">{value}</div>
    {detail && <div className="ds-metric-card-detail">{detail}</div>}
  </>;
  return <Card className={cn("ds-metric-card", className)} trackingId={trackingId} data-i7n-component="metric-card" data-i7n-name={trackingId} data-emphasis={emphasis === "title" ? "title" : undefined} {...props}>
    {help
      ? <MetricCardHelp title={title} help={help} label={helpLabel} trackingId={`${trackingId}.help`}>{body}</MetricCardHelp>
      : <><div className="ds-metric-card-title">{title}</div>{body}</>}
  </Card>;
}
