/**
 * @source i7n-ui/src/design-system/brand.tsx
 * @deps @/lib/utils, radix-ui, ./logo
 * @tracking-component brand
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Slot } from "radix-ui";
import { cn } from "@/lib/utils";
import { Logo } from "./logo";

export interface BrandProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Render the child element (e.g. a framework Link) as the brand root. */
  asChild?: boolean;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Product lockup: blue logo tile with a title and an optional subtitle. */
export function Brand({ title = "iteration.sh", subtitle, asChild = false, className, trackingId, children, ...props }: BrandProps) {
  const rootProps = {
    className: cn("ds-brand", className),
    "data-i7n-component": "brand",
    "data-i7n-name": trackingId,
    ...props,
  };
  const logo = <Logo size={44} showWordmark={false} tile="blue" trackingId={`${trackingId}.logo`} />;
  const text = (
    <span className="ds-brand-text">
      <span className="ds-brand-title">{title}</span>
      {subtitle && <span className="ds-brand-subtitle">{subtitle}</span>}
    </span>
  );
  if (asChild) {
    return <Slot.Root {...rootProps}>{logo}<Slot.Slottable>{children}</Slot.Slottable>{text}</Slot.Root>;
  }
  return <div {...rootProps}>{logo}{text}</div>;
}
