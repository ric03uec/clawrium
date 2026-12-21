/**
 * @source i7n-ui/src/design-system/button.tsx
 * @deps @/lib/utils, @/design-system/ui/button
 * @tracking-component button
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button as ShadcnButton } from "./ui/button";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "solid" | "outline" | "secondary" | "ghost" | "pill" | "destructive";
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  iconRight?: ReactNode;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Button({
  variant = "primary",
  size = "md",
  icon,
  iconRight,
  children,
  className,
  trackingId,
  ...props
}: ButtonProps) {
  return (
    <ShadcnButton
      variant={variant === "primary" || variant === "solid" || variant === "pill" ? "default" : variant}
      size={size === "md" ? "default" : size}
      className={cn("ds-button", className)}
      data-i7n-component="button"
      data-i7n-name={trackingId}
      data-variant={variant}
      data-size={size}
      trackingId={trackingId}
      {...props}
    >
      {icon}{children}{iconRight}
    </ShadcnButton>
  );
}
