/**
 * @source i7n-ui/src/design-system/comparison-table.tsx
 * @deps @/lib/utils
 * @tracking-component comparison-table
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface ComparisonTableProps extends HTMLAttributes<HTMLTableElement> {
  leftLabel?: string;
  rightLabel?: string;
  rows: [ReactNode, ReactNode][];
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function ComparisonTable({
  leftLabel = "Iteration",
  rightLabel = "Traditional CI",
  rows,
  className,
  trackingId,
  ...props
}: ComparisonTableProps) {
  return (
    <table
      className={cn("ds-comparison", className)}
      data-i7n-component="comparison-table"
      data-i7n-name={trackingId}
      {...props}
    >
      <thead><tr><th scope="col">{leftLabel}</th><th scope="col">{rightLabel}</th></tr></thead>
      <tbody>{rows.map(([left, right], index) => <tr key={index}><td>{left}</td><td>{right}</td></tr>)}</tbody>
    </table>
  );
}
