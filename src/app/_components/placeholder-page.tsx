import type { ReactNode } from "react";
import styles from "./narrow-shell.module.css";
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
    <PreviewShell className={styles.shell} title={title} active={route}>
      {children}
    </PreviewShell>
  );
}
