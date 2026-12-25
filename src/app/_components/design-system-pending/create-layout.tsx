// A page with a help panel: the content at two thirds of the width and the panel
// beside it, stacked on narrow screens. A create page's panel is "How it works".
import type { ReactNode } from "react";
import { Card } from "@/design-system/card";
import { Eyebrow } from "@/design-system/eyebrow";

export function SideLayout({ side, children }: { side: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">{children}</div>
      <div className="grid min-w-0">{side}</div>
    </div>
  );
}

export function CreateLayout({ steps, current, children }: { steps: string[]; current: number; children: ReactNode }) {
  return (
    <SideLayout
      side={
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
      }
    >
      {children}
    </SideLayout>
  );
}
