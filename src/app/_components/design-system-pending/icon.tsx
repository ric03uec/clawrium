// Glyphs the bundle's Icon does not have, drawn the way it draws its own.

import { ArrowLeft, Pencil, Settings, type LucideProps } from "lucide-react";

const icons = { "arrow-left": ArrowLeft, settings: Settings, pencil: Pencil };

export function PendingIcon({
  name,
  trackingId,
  size = 24,
  strokeWidth = 2,
  ...props
}: LucideProps & {
  name: keyof typeof icons;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}) {
  const Glyph = icons[name];
  return (
    <Glyph
      size={size}
      strokeWidth={strokeWidth}
      aria-hidden="true"
      data-i7n-component="icon"
      data-i7n-name={trackingId}
      data-icon={name}
      {...props}
    />
  );
}
