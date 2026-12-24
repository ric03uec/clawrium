// A native drop-down styled like the bundle's Input.
import type { SelectHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn("h-12 w-full rounded-lg border border-input bg-muted/30 px-3 text-sm disabled:opacity-60", className)}
      {...props}
    />
  );
}
