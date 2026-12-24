/**
 * @source i7n-ui/src/design-system/checklist.tsx
 * @deps lucide-react, @/lib/utils
 * @tracking-component checklist
 * ChecklistItem is structural and is owned by a tracked Checklist root.
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ChecklistProps extends HTMLAttributes<HTMLUListElement> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Checklist({ className, trackingId, ...props }: ChecklistProps) {
  return <ul className={cn("ds-checklist", className)} data-i7n-component="checklist" data-i7n-name={trackingId} {...props} />;
}

export interface ChecklistItemProps extends Omit<HTMLAttributes<HTMLLIElement>, "title"> {
  title: ReactNode;
  detail?: ReactNode;
  done?: boolean;
  action?: ReactNode;
}

export function ChecklistItem({ title, detail, done = false, action, className, ...props }: ChecklistItemProps) {
  return <li className={cn("ds-checklist-item", className)} {...props}>
    <span className="ds-checklist-status" role="img" aria-label={done ? "Done" : "Not done"}>{done && <Check size={12} strokeWidth={3} aria-hidden="true" />}</span>
    <span className="ds-checklist-copy"><span className="ds-checklist-title">{title}</span>{detail && <span className="ds-checklist-detail">{detail}</span>}</span>
    {action && <span className="ds-checklist-action">{action}</span>}
  </li>;
}
