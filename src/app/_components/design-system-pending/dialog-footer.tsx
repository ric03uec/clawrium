// The bundle's DialogFooter with a dividing line above the buttons.

import type { ComponentProps } from "react";
import { DialogFooter } from "@/design-system/ui/dialog";
import { cn } from "@/lib/utils";

export function DividedDialogFooter({
  className,
  trackingId,
  ...props
}: ComponentProps<typeof DialogFooter> & {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}) {
  return (
    <DialogFooter
      className={cn("border-t border-border pt-4", className)}
      data-i7n-name={trackingId}
      {...props}
    />
  );
}
