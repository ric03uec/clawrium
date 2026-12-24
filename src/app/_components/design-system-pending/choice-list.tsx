// A list of radio buttons or checkboxes, each with a line of detail. A choice
// that cannot be made is disabled and its detail says why.
import type { ReactNode } from "react";

export type Choice = {
  id: string;
  label: ReactNode;
  detail?: ReactNode;
  disabled?: boolean;
  // Shown after the label of a chosen row.
  extra?: ReactNode;
};

export function ChoiceList({
  legend,
  hint,
  name,
  multiple = false,
  choices,
  chosen,
  onChange,
}: {
  legend: string;
  hint?: ReactNode;
  name: string;
  multiple?: boolean;
  choices: Choice[];
  chosen: string[];
  onChange: (chosen: string[]) => void;
}) {
  return (
    <fieldset className="grid gap-1.5">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      {choices.map((choice) => {
        const checked = chosen.includes(choice.id);
        return (
          <div key={choice.id} className="flex min-h-5 flex-wrap items-center gap-3 [&_button]:h-5!">
            <label className={`flex min-w-0 flex-1 items-start gap-2 text-sm ${choice.disabled ? "text-muted-foreground" : "cursor-pointer"}`}>
              <input
                type={multiple ? "checkbox" : "radio"}
                name={name}
                className="mt-[3px]"
                checked={checked}
                disabled={choice.disabled}
                onChange={() =>
                  onChange(!multiple ? [choice.id] : checked ? chosen.filter((id) => id !== choice.id) : [...chosen, choice.id])
                }
              />
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 break-words">
                <span className="font-medium">{choice.label}</span>
                {choice.detail && <span className="text-xs text-muted-foreground">{choice.detail}</span>}
              </span>
            </label>
            {checked && choice.extra}
          </div>
        );
      })}
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </fieldset>
  );
}
