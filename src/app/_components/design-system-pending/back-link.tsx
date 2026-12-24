// The bundle's link style with an arrow, for "All ..." links.

import type { AnchorHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { PendingIcon } from "./icon";

export function BackLink({
  className,
  children,
  trackingId,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}) {
  return (
    <a
      className={cn(
        "ds-link inline-flex items-center gap-1 self-start",
        className,
      )}
      data-i7n-name={trackingId}
      {...props}
    >
      <PendingIcon
        name="arrow-left"
        size={16}
        trackingId="back-link.icon.arrow"
      />
      {children}
    </a>
  );
}
