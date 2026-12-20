/**
 * @source i7n-ui/src/design-system/avatar.tsx
 * @deps @/lib/utils, radix-ui
 * @tracking-component avatar
 */
"use client";

import type { ComponentProps } from "react";
import { Avatar as AvatarPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";

export interface AvatarProps extends Omit<ComponentProps<typeof AvatarPrimitive.Root>, "children"> {
  /** Person's name. Used for the image alt text and the initials fallback. */
  name: string;
  /** Image URL. When missing or failing to load, initials are shown. */
  src?: string | null;
  size?: "sm" | "md" | "lg";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? parts[parts.length - 1][0] ?? "" : "";
  return (first + last).toUpperCase();
}

/** Round user picture with an initials fallback. */
export function Avatar({ name, src, size = "md", className, trackingId, ...props }: AvatarProps) {
  return (
    <AvatarPrimitive.Root
      className={cn("ds-avatar", className)}
      data-i7n-component="avatar"
      data-i7n-name={trackingId}
      data-size={size}
      {...props}
    >
      {src ? <AvatarPrimitive.Image className="ds-avatar-image" src={src} alt={name} /> : null}
      <AvatarPrimitive.Fallback className="ds-avatar-fallback" aria-label={name}>
        {initials(name)}
      </AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}
