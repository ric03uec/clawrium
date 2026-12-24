/**
 * @source i7n-ui/src/design-system/picker-dialog.tsx
 * @deps @/lib/utils, @/design-system/ui/dialog, @/design-system/button, @/design-system/input, @/design-system/callout
 * @tracking-component picker-dialog
 */
"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Callout } from "./callout";
import { Input } from "./input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

export interface PickerDialogItem {
  id: string;
  label: string;
  detail?: string;
}

export interface PickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  items: PickerDialogItem[];
  onPick: (id: string) => void;
  confirmLabel?: ReactNode;
  cancelLabel?: ReactNode;
  searchPlaceholder?: string;
  emptyMessage?: ReactNode;
  pending?: boolean;
  error?: ReactNode;
  className?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Search, select, and confirm exactly one item in a controlled dialog. */
export function PickerDialog({
  open,
  onOpenChange,
  title,
  description,
  items,
  onPick,
  confirmLabel = "Select",
  cancelLabel = "Cancel",
  searchPlaceholder = "Search...",
  emptyMessage = "No items available.",
  pending = false,
  error,
  className,
  trackingId,
}: PickerDialogProps) {
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const searchId = `picker-search-${trackingId}`;
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const filteredItems = useMemo(() => items.filter((item) => (
    !normalizedSearch || `${item.label} ${item.detail ?? ""}`.toLocaleLowerCase().includes(normalizedSearch)
  )), [items, normalizedSearch]);
  const selectedItem = items.find((item) => item.id === selectedId);

  useEffect(() => {
    if (!open) return;
    const focusSearch = () => document.getElementById(searchId)?.focus();
    const frame = window.requestAnimationFrame(focusSearch);
    return () => window.cancelAnimationFrame(frame);
  }, [open, searchId]);

  const moveSelection = (direction: 1 | -1) => {
    if (!filteredItems.length) return;
    const currentIndex = filteredItems.findIndex((item) => item.id === selectedId);
    const nextIndex = currentIndex === -1
      ? (direction === 1 ? 0 : filteredItems.length - 1)
      : (currentIndex + direction + filteredItems.length) % filteredItems.length;
    setSelectedId(filteredItems[nextIndex].id);
  };

  const close = () => {
    if (!pending) onOpenChange(false);
  };
  const confirm = () => {
    if (!pending && selectedItem) onPick(selectedItem.id);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!pending) onOpenChange(next); }}>
      <DialogContent
        className={cn("ds-picker-dialog", className)}
        showCloseButton={false}
        data-i7n-component="picker-dialog"
        data-i7n-name={trackingId}
        trackingId={trackingId}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <Input
          id={searchId}
          type="search"
          value={search}
          disabled={pending}
          placeholder={searchPlaceholder}
          aria-label="Search items"
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") { event.preventDefault(); moveSelection(1); }
            if (event.key === "ArrowUp") { event.preventDefault(); moveSelection(-1); }
            if (event.key === "Enter") { event.preventDefault(); confirm(); }
            if (event.key === "Escape") { event.preventDefault(); close(); }
          }}
          trackingId={`${trackingId}.search`}
        />
        <ul className="ds-picker-dialog__items" aria-label="Items">
          {items.length === 0 && <li className="ds-picker-dialog__empty">{emptyMessage}</li>}
          {items.length > 0 && filteredItems.length === 0 && <li className="ds-picker-dialog__empty">No items match your search.</li>}
          {filteredItems.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="ds-picker-dialog__item"
                aria-pressed={item.id === selectedId}
                disabled={pending}
                onClick={() => setSelectedId(item.id)}
              >
                <span>{item.label}</span>
                {item.detail && <small>{item.detail}</small>}
              </button>
            </li>
          ))}
        </ul>
        {error && <Callout tone="danger" title={error} role="alert" trackingId={`${trackingId}.error`} />}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={close} trackingId={`${trackingId}.cancel`}>{cancelLabel}</Button>
          <Button disabled={pending || !selectedItem} onClick={confirm} trackingId={`${trackingId}.confirm`}>{confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
