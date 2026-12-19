/**
 * @source i7n-ui/src/design-system/field.tsx
 * @deps @/lib/utils, radix-ui
 * @tracking-component field
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";

export interface FieldProps extends HTMLAttributes<HTMLDivElement> {
  label: ReactNode;
  /** id of the control inside, so the label is associated with it. */
  htmlFor: string;
  hint?: ReactNode;
  error?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Label above a form control, with optional hint and error text. */
export function Field({ label, htmlFor, hint, error, className, trackingId, children, ...props }: FieldProps) {
  return (
    <div
      className={cn("ds-field", className)}
      data-i7n-component="field"
      data-i7n-name={trackingId}
      data-invalid={error ? true : undefined}
      {...props}
    >
      <label className="ds-field-label" htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && !error && <span className="ds-field-hint">{hint}</span>}
      {error && <span className="ds-field-error" role="alert">{error}</span>}
    </div>
  );
}

export interface FieldGroupProps extends HTMLAttributes<HTMLElement> {
  /** Render the child element (e.g. a <form>) as the group. */
  asChild?: boolean;
}

/** Vertical stack of fields. Structural: tracked through its fields. */
export function FieldGroup({ asChild = false, className, ...props }: FieldGroupProps) {
  const Comp = asChild ? Slot.Root : "div";
  return <Comp className={cn("ds-field-group", className)} {...props} />;
}
