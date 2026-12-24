/**
 * @source i7n-ui/src/design-system/auth-card.tsx
 * @deps @/lib/utils, ./brand
 * @tracking-component auth-card
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Brand } from "./brand";

export interface AuthCardProps extends Omit<HTMLAttributes<HTMLElement>, "title"> {
  title?: ReactNode;
  subtitle?: ReactNode;
  /** Muted line under the card content (e.g. a help link). */
  footer?: ReactNode;
  /** Iteration logo tile colour. */
  tile?: "blue" | "dark";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Full-viewport centred card for sign-in and similar unauthenticated pages. */
export function AuthCard({ title, subtitle, footer, tile = "blue", className, trackingId, children, ...props }: AuthCardProps) {
  return (
    <div className="ds-auth-page">
      <section
        className={cn("ds-auth-card", className)}
        data-i7n-component="auth-card"
        data-i7n-name={trackingId}
        {...props}
      >
        <Brand title={title} subtitle={subtitle} tile={tile} trackingId={`${trackingId}.brand`} />
        {children}
        {footer && <div className="ds-auth-footer">{footer}</div>}
      </section>
    </div>
  );
}
