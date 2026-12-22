/**
 * @source i7n-ui/src/design-system/action-list.tsx
 * @deps @/lib/utils
 * @tracking-component action-list
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface ActionListProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title: ReactNode;
  tone?: "default" | "danger";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** A titled group of settings or product actions. Compose with ActionRow. */
export function ActionList({ title, tone = "default", className, trackingId, children, ...props }: ActionListProps) {
  return (
    <section className={cn("ds-action-list", className)} data-i7n-component="action-list" data-i7n-name={trackingId} data-tone={tone} {...props}>
      <h2 className="ds-action-list__title">{title}</h2>
      <div className="ds-action-list__container">{children}</div>
    </section>
  );
}

export interface ActionRowProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  description: ReactNode;
  action: ReactNode;
}

/** One action-list row. Structural: tracked through its ActionList. */
export function ActionRow({ title, description, action, className, ...props }: ActionRowProps) {
  return (
    <div className={cn("ds-action-row", className)} {...props}>
      <div className="ds-action-row__copy">
        <div className="ds-action-row__title">{title}</div>
        <div className="ds-action-row__description">{description}</div>
      </div>
      <div className="ds-action-row__action">{action}</div>
    </div>
  );
}
