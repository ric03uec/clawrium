/**
 * @source i7n-ui/src/design-system/data-table-cell.tsx
 * @deps @/lib/utils
 * @tracking-component data-table
 * DataTableText and DataTableStack are structural table-cell layouts owned by DataTable.
 */
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export function DataTableText({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("ds-data-table-text", className)} {...props} />;
}

export interface DataTableStackProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  detail: ReactNode;
}

export function DataTableStack({ title, detail, className, ...props }: DataTableStackProps) {
  return <div className={cn("ds-data-table-stack", className)} {...props}><span>{title}</span><small>{detail}</small></div>;
}
