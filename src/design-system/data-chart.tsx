/**
 * @source i7n-ui/src/design-system/data-chart.tsx
 * @deps recharts, @/lib/utils
 * @tracking-component data-chart
 */
"use client";

import type { HTMLAttributes } from "react";
import {
  Bar, BarChart, CartesianGrid, Label, Legend, Line, LineChart,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { cn } from "@/lib/utils";

export interface ChartSeries {
  key: string;
  label: string;
  color?: string;
}

export interface DataChartProps extends HTMLAttributes<HTMLDivElement> {
  title: string;
  description?: string;
  data: Record<string, string | number | null | undefined>[];
  xKey: string;
  xLabel: string;
  yLabel: string;
  series: ChartSeries[];
  kind?: "line" | "bar";
  yMax?: number;
  formatValue?: (value: number) => string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

const seriesColors = ["#3b82f6", "#16a3b8", "#e9a23b", "#a78bfa"];

export function DataChart({
  title, description, data, xKey, xLabel, yLabel, series, kind = "line",
  yMax, formatValue = (value) => value.toLocaleString(), className, trackingId, ...props
}: DataChartProps) {
  const axes = <>
    <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
    <XAxis dataKey={xKey} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} tickLine={false} axisLine={{ stroke: "var(--border)" }} height={54}>
      <Label value={xLabel} position="insideBottom" offset={0} style={{ fill: "var(--foreground)", fontSize: 12, fontWeight: 600 }} />
    </XAxis>
    <YAxis width={72} domain={[0, yMax ?? "auto"]} tick={{ fill: "var(--muted-foreground)", fontSize: 12 }} tickLine={false} axisLine={false} tickFormatter={formatValue}>
      <Label value={yLabel} angle={-90} position="insideLeft" style={{ textAnchor: "middle", fill: "var(--foreground)", fontSize: 12, fontWeight: 600 }} />
    </YAxis>
    <Tooltip formatter={(value, name) => [typeof value === "number" ? formatValue(value) : value, name]} contentStyle={{ background: "var(--surface-card)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--foreground)" }} labelStyle={{ color: "var(--foreground)" }} />
    {series.length > 1 && <Legend verticalAlign="top" height={36} />}
  </>;

  return (
    <div
      className={cn("ds-data-chart", className)}
      data-i7n-component="data-chart"
      data-i7n-name={trackingId}
      {...props}
    >
      <div className="ds-data-chart-heading"><h2>{title}</h2>{description && <p>{description}</p>}</div>
      {data.length && series.length ? (
        <div className="ds-data-chart-plot" role="img" aria-label={`${title}. X axis: ${xLabel}. Y axis: ${yLabel}. ${series.map((item) => item.label).join(", ")}.`}>
          <ResponsiveContainer width="100%" height="100%">
            {kind === "line" ? <LineChart data={data} margin={{ top: 16, right: 24, bottom: 12, left: 12 }}>
              {axes}
              {series.map((item, index) => <Line key={item.key} dataKey={item.key} name={item.label} type="monotone" stroke={item.color ?? seriesColors[index % seriesColors.length]} strokeWidth={2.5} dot={{ r: data.length === 1 ? 6 : 4, strokeWidth: 2, fill: "var(--surface-card)" }} activeDot={{ r: 7 }} isAnimationActive={false} label={data.length === 1 ? { position: "top", fill: "var(--foreground)", formatter: (value) => typeof value === "number" ? formatValue(value) : String(value ?? "") } : false} />)}
            </LineChart> : <BarChart data={data} margin={{ top: 16, right: 24, bottom: 12, left: 12 }}>
              {axes}
              {series.map((item, index) => <Bar key={item.key} dataKey={item.key} name={item.label} fill={item.color ?? seriesColors[index % seriesColors.length]} radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} label={data.length === 1 ? { position: "top", fill: "var(--foreground)", formatter: (value) => typeof value === "number" ? formatValue(value) : String(value ?? "") } : false} />)}
            </BarChart>}
          </ResponsiveContainer>
        </div>
      ) : <div className="ds-data-chart-empty">No data available</div>}
    </div>
  );
}
