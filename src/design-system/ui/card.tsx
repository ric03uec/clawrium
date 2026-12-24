/**
 * @source i7n-ui/src/design-system/ui/card.tsx
 * @deps @/lib/utils
 * @tracking-component shadcn-card
 * Subcomponents (CardHeader, CardFooter, ...) are composed inside a tracked Card root and do not require trackingId.
 */
import * as React from "react";
import { cn } from "@/lib/utils";

export type CardProps = React.ComponentProps<"div"> & {
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
};

function Card({ className, trackingId, ...props }: CardProps) {
  return (
    <div
      data-slot="card"
      data-i7n-component="shadcn-card"
      data-i7n-name={trackingId}
      className={cn(
        "flex flex-col gap-6 rounded-xl border bg-card py-6 text-card-foreground shadow-sm",
        className
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-2 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6",
        className
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("leading-none font-semibold", className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-6", className)}
      {...props}
    />
  );
}

type CardFooterProps = React.ComponentProps<"div"> & {
  /** Actions shown at the start of the footer row. */
  actions?: React.ReactNode;
  /** Optional muted context shown after the actions. */
  note?: React.ReactNode;
};

function CardFooter({ className, actions, note, children, ...props }: CardFooterProps) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center gap-2.5 px-6 [.border-t]:pt-6", className)}
      {...props}
    >
      {actions ?? children}
      {note && <span data-slot="card-footer-note" className="ds-card-footer-note">{note}</span>}
    </div>
  );
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
};
