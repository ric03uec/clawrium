/**
 * @source i7n-ui/src/design-system/data-table.tsx
 * @deps @tanstack/react-table, lucide-react, @/lib/utils, ./input, ./ui/table
 * @tracking-component data-table
 */
"use client";

import { useState, type ReactNode } from "react";
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { cn } from "@/lib/utils";
import { Input } from "./input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table";

export interface DataTableProps<TData> {
  /** Accessor values drive search and sorting; cell renderers only change presentation. */
  columns: ColumnDef<TData, unknown>[];
  data: TData[];
  title?: string;
  searchPlaceholder?: string;
  pageSize?: number;
  headerActions?: ReactNode;
  emptyMessage?: string;
  /** Show the search box. Defaults to true; turn off for short, fixed lists. */
  searchable?: boolean;
  /** Noun used by the row count, e.g. `{ one: "admin", other: "admins" }`. Defaults to item/items. */
  itemLabel?: { one: string; other: string };
  className?: string;
  /** `compact` uses tighter cell padding for wide tables with many columns or row actions. */
  density?: "default" | "compact";
  /** Makes rows clickable. Clicks on links/buttons/inputs inside a row are ignored. */
  onRowClick?: (row: TData) => void;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function DataTable<TData>({
  columns,
  data,
  title,
  searchPlaceholder = "Search...",
  pageSize = 10,
  headerActions,
  emptyMessage = "No items yet",
  searchable = true,
  itemLabel = { one: "item", other: "items" },
  className,
  density = "default",
  onRowClick,
  trackingId,
}: DataTableProps<TData>) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [search, setSearch] = useState("");

  const table = useReactTable({
    data,
    columns,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    globalFilterFn: "includesString",
    sortDescFirst: false,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    initialState: { pagination: { pageSize } },
  });

  const filteredCount = table.getFilteredRowModel().rows.length;
  const pageIndex = table.getState().pagination.pageIndex;
  const visibleRows = table.getRowModel().rows;
  const start = filteredCount ? pageIndex * table.getState().pagination.pageSize + 1 : 0;
  const end = Math.min(start + visibleRows.length - 1, filteredCount);

  return (
    <section
      className={cn("ds-data-table", className)}
      aria-label={title ?? "Data table"}
      data-i7n-component="data-table"
      data-i7n-name={trackingId}
      data-density={density}
    >
      <div className="ds-data-table-toolbar">
        <div className="ds-data-table-heading">
          {title && <h2>{title}</h2>}
          <span className="ds-data-table-count" aria-live="polite">{filteredCount} {filteredCount === 1 ? itemLabel.one : itemLabel.other}</span>
        </div>
        <div className="ds-data-table-tools">
          {searchable && <label className="ds-data-table-search">
            <Search size={16} aria-hidden="true" />
            <Input
              trackingId={`${trackingId}.search`}
              type="search"
              size="sm"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={searchPlaceholder}
              aria-label={title ? `Search ${title}` : "Search table"}
            />
          </label>}
          {headerActions}
        </div>
      </div>

      <div className="ds-data-table-scroll">
        <Table trackingId={`${trackingId}.table`}>
          <TableHeader>
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => {
                  const direction = header.column.getIsSorted();
                  return (
                    <TableHead
                      key={header.id}
                      scope="col"
                      aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}
                      data-align={header.column.columnDef.meta?.align ?? "left"}
                    >
                      {header.isPlaceholder ? null : header.column.getCanSort() ? (
                        <button
                          type="button"
                          className="ds-data-table-sort"
                          data-i7n-name={`${trackingId}.sort.${header.column.id}`}
                          onClick={header.column.getToggleSortingHandler()}
                        >
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {direction === "asc" ? <ArrowUp size={14} aria-hidden="true" /> :
                            direction === "desc" ? <ArrowDown size={14} aria-hidden="true" /> :
                              <ArrowUpDown size={14} aria-hidden="true" />}
                        </button>
                      ) : flexRender(header.column.columnDef.header, header.getContext())}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {visibleRows.length ? visibleRows.map((row) => (
              <TableRow
                key={row.id}
                data-clickable={onRowClick ? "" : undefined}
                onClick={onRowClick ? (event) => {
                  if ((event.target as HTMLElement).closest("a, button, input, select, label")) return;
                  onRowClick(row.original);
                } : undefined}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id} data-align={cell.column.columnDef.meta?.align ?? "left"}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            )) : (
              <TableRow><TableCell className="ds-data-table-empty" colSpan={table.getVisibleLeafColumns().length}>
                {data.length ? "No matching results. Try another search." : emptyMessage}
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      {filteredCount > pageSize && (
        <div className="ds-data-table-footer">
          <span>Showing {start}–{end} of {filteredCount}</span>
          <div className="ds-data-table-pagination">
            <button
              type="button"
              onClick={() => table.previousPage()}
              disabled={!table.getCanPreviousPage()}
              aria-label="Previous page"
              data-i7n-name={`${trackingId}.pagination.previous`}
            >
              <ChevronLeft size={16} />
            </button>
            <span>Page {pageIndex + 1} of {table.getPageCount()}</span>
            <button
              type="button"
              onClick={() => table.nextPage()}
              disabled={!table.getCanNextPage()}
              aria-label="Next page"
              data-i7n-name={`${trackingId}.pagination.next`}
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
