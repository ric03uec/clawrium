/**
 * @source i7n-ui/src/design-system/textarea.tsx
 * @deps @/lib/utils, @/design-system/ui/textarea
 * @tracking-component textarea
 */
import type { TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { Textarea as ShadcnTextarea } from "./ui/textarea";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  size?: "sm" | "lg";
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Textarea({ size = "lg", className, trackingId, ...props }: TextareaProps) {
  return (
    <ShadcnTextarea
      className={cn("ds-textarea", className)}
      data-i7n-component="textarea"
      data-i7n-name={trackingId}
      data-size={size}
      trackingId={trackingId}
      {...props}
    />
  );
}
