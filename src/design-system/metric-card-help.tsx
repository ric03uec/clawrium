/**
 * @source i7n-ui/src/design-system/metric-card-help.tsx
 * @deps lucide-react, ./row-action
 * @tracking-component metric-card
 * MetricCardHelp is structural and owned by MetricCard, which passes the derived id for its button.
 * It is a separate client file so a MetricCard without help text stays free of client state.
 */
"use client";

import { useId, useState, type ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { RowAction } from "./row-action";

export interface MetricCardHelpProps {
  title: ReactNode;
  help: ReactNode;
  label: string;
  trackingId: string;
  children: ReactNode;
}

export function MetricCardHelp({ title, help, label, trackingId, children }: MetricCardHelpProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return <>
    <div className="ds-metric-card-heading">
      <div className="ds-metric-card-title">{title}</div>
      <RowAction className="ds-metric-card-help-button" icon={<CircleHelp aria-hidden="true" />} label={label} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)} trackingId={trackingId} />
    </div>
    {children}
    <div id={panelId} className="ds-metric-card-help" hidden={!open}>{help}</div>
  </>;
}
