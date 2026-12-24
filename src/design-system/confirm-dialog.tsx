/**
 * @source i7n-ui/src/design-system/confirm-dialog.tsx
 * @deps @/lib/utils, @/design-system/ui/dialog, @/design-system/button, @/design-system/callout
 * @tracking-component confirm-dialog
 */
"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Callout } from "./callout";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel?: ReactNode;
  /** `destructive` for irreversible actions such as delete. */
  tone?: "default" | "destructive";
  onConfirm: () => void;
  /** Disables both buttons while the action runs. */
  pending?: boolean;
  /** Rejection shown inside the dialog; the dialog stays open. */
  error?: ReactNode;
  className?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Confirmation step before an action. Cancel closes it; confirm calls onConfirm. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Cancel",
  tone = "default",
  onConfirm,
  pending = false,
  error,
  className,
  trackingId,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent
        className={cn("ds-confirm-dialog", className)}
        showCloseButton={false}
        data-i7n-component="confirm-dialog"
        data-tone={tone}
        trackingId={trackingId}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {error && <Callout tone="danger" title={error} role="alert" trackingId={`${trackingId}.error`} />}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => onOpenChange(false)} trackingId={`${trackingId}.cancel`}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === "destructive" ? "destructive" : "primary"}
            disabled={pending}
            onClick={onConfirm}
            trackingId={`${trackingId}.confirm`}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
