import type { ReactNode } from "react";
import { PreviewShell } from "./preview-shell";

export function PlaceholderPage({
  title,
  route,
  children,
}: {
  title: string;
  route: string;
  children: ReactNode;
}) {
  return (
    <PreviewShell title={title} subtitle="Not available yet" active={route}>
      {children}
    </PreviewShell>
  );
}
