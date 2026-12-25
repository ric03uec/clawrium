// A page with a help panel: the content at two thirds of the width and the panel
// beside it, stacked on narrow screens. A sandbox's configuration is such a panel.
import type { ReactNode } from "react";

export function SideLayout({ side, children }: { side: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-6 lg:grid-cols-3">
      <div className="min-w-0 lg:col-span-2">{children}</div>
      <div className="grid min-w-0">{side}</div>
    </div>
  );
}
