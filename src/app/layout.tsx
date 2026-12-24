import type { Metadata } from "next";
import "@/design-system/fonts.css";
import "@/design-system/shadcn.css";
import "@/design-system/styles.css";
import "./_components/design-system-pending/data-table-narrow.css";
import "./_components/design-system-pending/narrow-pages.css";
import "./_components/design-system-pending/page-frame.css";
export const metadata: Metadata = { title: "Clawrium design system catalogue" };
export default function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="iteration-design-system" style={{ padding: 0 }}>
        {children}
      </body>
    </html>
  );
}
