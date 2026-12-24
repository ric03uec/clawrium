// Monospace text for addresses, identifiers, versions, models and fingerprints.

import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export function CodeText({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <code
      className={cn("font-[family-name:var(--font-mono)]", className)}
      {...props}
    />
  );
}
