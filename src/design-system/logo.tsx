/**
 * @source i7n-ui/src/design-system/logo.tsx
 * @deps @/lib/utils
 * @tracking-component logo
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export interface LogoProps extends HTMLAttributes<HTMLDivElement> {
  size?: number;
  showWordmark?: boolean;
  tile?: "dark" | "blue" | "light";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Logo({
  size = 44,
  showWordmark = true,
  tile = "dark",
  className,
  style,
  trackingId,
  ...props
}: LogoProps) {
  return (
    <div
      className={cn("ds-logo", className)}
      data-i7n-component="logo"
      data-i7n-name={trackingId}
      data-tile={tile}
      style={{ fontSize: size / 2, ...style }}
      {...props}
    >
      <span className="ds-logo-mark" aria-label="Iteration">i.</span>
      {showWordmark && <span>iteration.sh</span>}
    </div>
  );
}
