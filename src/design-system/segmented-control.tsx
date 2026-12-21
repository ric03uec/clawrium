/**
 * @source i7n-ui/src/design-system/segmented-control.tsx
 * @deps @/lib/utils, radix-ui
 * @tracking-component segmented-control
 */
"use client";

import type { ReactNode } from "react";
import { ToggleGroup } from "radix-ui";
import { cn } from "@/lib/utils";

export interface SegmentedControlOption {
  value: string;
  label: ReactNode;
  /** Optional count shown after the label. */
  count?: number;
}

export interface SegmentedControlProps {
  options: SegmentedControlOption[];
  value: string;
  onValueChange: (value: string) => void;
  /** Accessible name for the group, e.g. "Filter by status". */
  label: string;
  className?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

/** Single-choice row of segments, e.g. a status filter above a table. Always has one value selected. */
export function SegmentedControl({ options, value, onValueChange, label, className, trackingId }: SegmentedControlProps) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => { if (next) onValueChange(next); }}
      aria-label={label}
      className={cn("ds-segmented", className)}
      data-i7n-component="segmented-control"
      data-i7n-name={trackingId}
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className="ds-segmented-item"
          data-i7n-name={`${trackingId}.${option.value}`}
        >
          {option.label}
          {option.count !== undefined && <span className="ds-segmented-count">{option.count}</span>}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
