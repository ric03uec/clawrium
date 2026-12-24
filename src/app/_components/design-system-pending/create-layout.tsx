// A create page: the form at two thirds of the width and "How it works" beside
// it, stacked on narrow screens.
import type { ReactNode } from "react";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";

export function CreateLayout({ steps, current, children }: { steps: string[]; current: number; children: ReactNode }) {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">{children}</div>
      <Card trackingId="create-layout.card.how" className="bg-secondary! p-4">
        <Eyebrow trackingId="create-layout.eyebrow.how">How it works</Eyebrow>
        <ol className="grid list-decimal gap-2 pl-5 pt-2 text-sm">
          {steps.map((step, index) => (
            <li key={step} className={index === current ? "font-bold" : undefined} aria-current={index === current ? "step" : undefined}>
              {step}
            </li>
          ))}
        </ol>
      </Card>
    </div>
  );
}
