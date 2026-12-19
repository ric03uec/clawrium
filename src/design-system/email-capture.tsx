/**
 * @source i7n-ui/src/design-system/email-capture.tsx
 * @deps @/lib/utils, ./input, ./button
 * @tracking-component email-capture
 */
"use client";

import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { Input } from "./input";
import { Button } from "./button";

export interface EmailCaptureProps extends Omit<HTMLAttributes<HTMLFormElement>, "onSubmit"> {
  placeholder?: string;
  cta?: string;
  boxed?: boolean;
  onSubmit?: (email: string) => void;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function EmailCapture({
  placeholder = "you@company.com",
  cta = "Get Access",
  boxed = true,
  onSubmit,
  className,
  trackingId,
  ...props
}: EmailCaptureProps) {
  return (
    <form
      className={cn(boxed && "ds-card", className)}
      data-i7n-component="email-capture"
      data-i7n-name={trackingId}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit?.(new FormData(event.currentTarget).get("email")?.toString() ?? "");
      }}
      {...props}
    >
      <div className="ds-email-capture">
        <Input
          trackingId={`${trackingId}.email`}
          type="email"
          name="email"
          aria-label="Email address"
          required
          placeholder={placeholder}
        />
        <Button trackingId={`${trackingId}.submit`} type="submit" size="lg">{cta}</Button>
      </div>
    </form>
  );
}
