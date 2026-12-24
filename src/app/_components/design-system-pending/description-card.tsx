// The description of an object and the button that edits it.
import type { ReactNode } from "react";
import { Button } from "@/design-system/button";
import { Card } from "@/design-system/card";
import { PendingIcon } from "./icon";

export function DescriptionCard({ text, onEdit, children }: { text?: string; onEdit: () => void; children?: ReactNode }) {
  return (
    <Card trackingId="description-card.card.root" className="pending-description">
      <div className="flex items-center justify-between gap-3">
        <span className="pending-description-heading">Description</span>
        <Button
          trackingId="description-card.button.edit"
          type="button"
          size="sm"
          variant="ghost"
          icon={<PendingIcon name="pencil" size={12} trackingId="description-card.icon.edit" />}
          aria-label="Edit description"
          onClick={onEdit}
        >
          Edit
        </Button>
      </div>
      {text ? <p className="break-words text-sm">{text}</p> : <p className="text-sm italic text-muted-foreground">No description yet.</p>}
      {children}
    </Card>
  );
}
