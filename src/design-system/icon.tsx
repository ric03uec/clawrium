/**
 * @source i7n-ui/src/design-system/icon.tsx
 * @deps lucide-react
 * @tracking-component icon
 */
import type { LucideProps } from "lucide-react";
import {
  Activity, ArrowDown, ArrowRight, ArrowUpRight, Check, CheckCircle2,
  ChevronsRight, ClipboardCheck, Code2, Cpu, GitBranch, GitCommit,
  Layers, Lock, Plus, ShieldCheck, Sparkles, TerminalSquare, TriangleAlert, X, Zap,
} from "lucide-react";

export type IconName =
  | "arrow-right" | "arrow-up-right" | "chevrons-right" | "code" | "terminal"
  | "check" | "circle-check" | "triangle-alert" | "lock" | "zap"
  | "clipboard-check" | "shield-check" | "git-commit" | "git-branch"
  | "cpu" | "layers" | "activity" | "sparkles" | "arrow-down" | "x" | "plus";

const icons = {
  "arrow-right": ArrowRight, "arrow-up-right": ArrowUpRight, "chevrons-right": ChevronsRight,
  code: Code2, terminal: TerminalSquare, check: Check, "circle-check": CheckCircle2,
  "triangle-alert": TriangleAlert, lock: Lock, zap: Zap, "clipboard-check": ClipboardCheck,
  "shield-check": ShieldCheck, "git-commit": GitCommit, "git-branch": GitBranch,
  cpu: Cpu, layers: Layers, activity: Activity, sparkles: Sparkles,
  "arrow-down": ArrowDown, x: X, plus: Plus,
} satisfies Record<IconName, React.ComponentType<LucideProps>>;

export interface IconProps extends LucideProps {
  /** Icon glyph id. */
  name: IconName;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function Icon({ name, trackingId, size = 24, strokeWidth = 2, ...props }: IconProps) {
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
