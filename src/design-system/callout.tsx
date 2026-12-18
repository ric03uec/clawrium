/**
 * @source i7n-ui/src/design-system/callout.tsx
 * @deps @/lib/utils
 * @tracking-component callout
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type CalloutTone = "info" | "warning" | "danger" | "success";

export interface CalloutProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  tone?: CalloutTone;
  icon?: ReactNode;
  title: ReactNode;
  /** Slot rendered in the head row next to the title (e.g. a status chip). */
  action?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Attention-grabbing card used to surface a blocked / failed / needs-input
 *  state with a short title, optional longer explanation (children), optional
 *  icon and an optional head-row action slot. A title-only callout is the
 *  inline form for actionable rejection messages. */
export function Callout({
  tone = "info",
  icon,
  title,
  action,
  children,
  className,
  trackingId,
  ...props
}: CalloutProps) {
  return (
    <div
      className={cn("ds-callout", className)}
      data-i7n-component="callout"
      data-i7n-name={trackingId}
      data-tone={tone}
      {...props}
    >
      <div className="ds-callout__head">
        <div className="ds-callout__title">
          {icon}
          <span>{title}</span>
        </div>
        {action && <div className="ds-callout__action">{action}</div>}
      </div>
      {children && <div className="ds-callout__body">{children}</div>}
    </div>
  );
}
