/**
 * @source i7n-ui/src/design-system/row-action.tsx
 * @deps ./button
 * @tracking-component row-action
 */
import type { ReactNode } from "react";
import { Button, type ButtonProps } from "./button";

export interface RowActionProps extends Omit<ButtonProps, "children" | "trackingId" | "icon" | "iconRight" | "variant" | "size"> {
  icon: ReactNode;
  /** Required accessible name and native tooltip text. */
  label: string;
  tone?: "neutral" | "primary" | "destructive" | "success";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** A compact, icon-only action for a table row or other dense action area. */
export function RowAction({ icon, label, tone = "neutral", className, trackingId, title, type = "button", ...props }: RowActionProps) {
  return <Button type={type} variant="ghost" size="sm" className={className ? `ds-row-action ${className}` : "ds-row-action"} aria-label={label} title={title ?? label} data-i7n-component="row-action" data-i7n-name={trackingId} data-tone={tone} trackingId={trackingId} {...props}>{icon}</Button>;
}

/** Structural layout for adjacent row actions. */
export function RowActions({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={className ? `ds-row-actions ${className}` : "ds-row-actions"} {...props} />;
}
