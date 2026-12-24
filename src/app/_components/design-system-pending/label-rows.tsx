// Labels edited as key and value rows, so that nobody has to write JSON.
import { useState } from "react";
import { Button } from "@/design-system/button";
import { Input } from "@/design-system/input";

export type LabelRow = [key: string, value: string];

export const toRows = (labels: Record<string, string>): LabelRow[] =>
  Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));

// Empty rows are ignored; a row with only one side, or a repeated key, is refused.
export function fromRows(rows: LabelRow[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const [rawKey, rawValue] of rows) {
    const key = rawKey.trim();
    const value = rawValue.trim();
    if (!key && !value) continue;
    if (!key || !value) throw Error("Every label needs both a key and a value.");
    if (Object.hasOwn(labels, key)) throw Error(`The label key ${key} is used twice.`);
    labels[key] = value;
  }
  return labels;
}

export function LabelRows({ initial, onChange }: { initial: LabelRow[]; onChange: (rows: LabelRow[]) => void }) {
  const [rows, setRows] = useState(() => (initial.length ? initial : ([["", ""]] as LabelRow[])));
  const update = (next: LabelRow[]) => {
    setRows(next);
    onChange(next);
  };
  const edit = (index: number, side: 0 | 1, text: string) =>
    update(rows.map((row, at) => (at === index ? ((side ? [row[0], text] : [text, row[1]]) as LabelRow) : row)));
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-2 text-sm font-medium">Labels</legend>
      {rows.map(([key, value], index) => (
        <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2">
          <Input trackingId="label-rows.input.key" aria-label={`Label ${index + 1} key`} placeholder="key" value={key} onChange={(event) => edit(index, 0, event.target.value)} />
          <Input trackingId="label-rows.input.value" aria-label={`Label ${index + 1} value`} placeholder="value" value={value} onChange={(event) => edit(index, 1, event.target.value)} />
          <Button trackingId="label-rows.button.remove" type="button" variant="ghost" size="sm" aria-label={`Remove label ${index + 1}`} onClick={() => update(rows.filter((_, at) => at !== index))}>
            Remove
          </Button>
        </div>
      ))}
      <Button trackingId="label-rows.button.add" type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => update([...rows, ["", ""]])}>
        Add label
      </Button>
    </fieldset>
  );
}
