// The small grey chip for identifiers, addresses, versions, models, user names
// and fingerprints.

import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

export function CodeText({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return (
    <code
      className={cn("break-all rounded bg-muted px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[0.85em]", className)}
      {...props}
    />
  );
}
