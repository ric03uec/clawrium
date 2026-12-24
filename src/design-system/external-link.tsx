/**
 * @source i7n-ui/src/design-system/external-link.tsx
 * @deps lucide-react, @/lib/utils
 * @tracking-component external-link
 */
import type { AnchorHTMLAttributes } from "react";
import { ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ExternalLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "target" | "rel"> {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function ExternalLink({ className, children, trackingId, ...props }: ExternalLinkProps) {
  return <a className={cn("ds-external-link", className)} data-i7n-component="external-link" data-i7n-name={trackingId} target="_blank" rel="noreferrer" {...props}>{children}<ArrowUpRight size={12} aria-hidden="true" /></a>;
}
