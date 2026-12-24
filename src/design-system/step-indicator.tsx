/**
 * @source i7n-ui/src/design-system/step-indicator.tsx
 * @deps lucide-react, @/lib/utils
 * @tracking-component step-indicator
 * Display only: the caller owns the steps and which one is current.
 */
import type { HTMLAttributes } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface StepIndicatorProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  /** Step names, in order. */
  steps: readonly string[];
  /** Zero-based index of the current step. Earlier steps show as done; `steps.length` or more shows every step as done. */
  current: number;
  /** Accessible name of the step list. */
  label?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

const STATE_TEXT = { done: "Done", current: "Current", remaining: "Remaining" } as const;

export function StepIndicator({ steps, current, label = "Progress", className, trackingId, ...props }: StepIndicatorProps) {
  return (
    <nav className={cn("ds-step-indicator", className)} aria-label={label} data-i7n-component="step-indicator" data-i7n-name={trackingId} {...props}>
      <ol className="ds-step-indicator-list" role="list">
        {steps.map((step, index) => {
          const state = index < current ? "done" : index === current ? "current" : "remaining";
          return (
            <li key={`${index}-${step}`} className="ds-step-indicator-step" data-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span className="ds-step-indicator-marker" aria-hidden="true">{state === "done" ? <Check size={13} strokeWidth={3} /> : index + 1}</span>
              <span className="ds-step-indicator-label">{step}<span className="ds-step-indicator-state"> ({STATE_TEXT[state]})</span></span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
