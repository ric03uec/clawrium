// The bundle's ConfirmDialog with a ghost Cancel and a dividing footer line.
import type { ReactNode } from "react";
import { Button } from "@/design-system/button";
import { Callout } from "@/design-system/callout";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/design-system/ui/dialog";
import { DividedDialogFooter } from "./dialog-footer";

export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  destructive = false,
  pending = false,
  error,
  onCancel,
  onConfirm,
}: {
  title: ReactNode;
  description: ReactNode;
  confirmLabel: ReactNode;
  destructive?: boolean;
  pending?: boolean;
  error?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onCancel()}>
      <DialogContent trackingId="confirm-dialog.dialog.root" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div>{description}</div>
          </DialogDescription>
        </DialogHeader>
        {error && <Callout trackingId="confirm-dialog.callout.error" tone="danger" title={error} role="alert" />}
        <DividedDialogFooter trackingId="confirm-dialog.footer.actions">
          <Button trackingId="confirm-dialog.button.cancel" type="button" variant="ghost" disabled={pending} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            trackingId="confirm-dialog.button.confirm"
            type="button"
            variant={destructive ? "destructive" : "primary"}
            disabled={pending}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </DividedDialogFooter>
      </DialogContent>
    </Dialog>
  );
}
