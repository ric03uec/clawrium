/**
 * @source i7n-ui/src/design-system/agent-logo.tsx
 * @deps @/lib/utils
 * @tracking-component agent-logo
 */
import type { HTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const AGENT_LOGOS: Record<string, string> = {
  "claude-code": "/agents/claude.svg",
  codex: "/agents/openai.svg",
  opencode: "/agents/opencode.svg",
  cursor: "/agents/cursor.svg",
  warp: "/agents/warp.svg",
  herdr: "/agents/herdr.png",
  pi: "/agents/pi.svg",
  openrouter: "/agents/openrouter.svg",
};

/** Marks whose owner publishes a separate file for dark backgrounds. */
const AGENT_LOGOS_DARK: Record<string, string> = {
  openrouter: "/agents/openrouter-dark.svg",
};

export interface AgentLogoProps extends HTMLAttributes<HTMLElement> {
  kind: string;
  size?: number;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

export function AgentLogo({ kind, size = 16, className, trackingId, ...props }: AgentLogoProps) {
  const src = AGENT_LOGOS[kind];
  if (!src) {
    return (
      <span
        className={cn("ds-agent-logo-glyph", className)}
        data-i7n-component="agent-logo"
        data-i7n-name={trackingId}
        data-kind={kind}
        style={{ width: size, height: size, fontSize: size * 0.68 }}
        aria-label={kind}
        {...props}
      >
        {kind.charAt(0).toUpperCase()}
      </span>
    );
  }
  const darkSrc = AGENT_LOGOS_DARK[kind];
  if (darkSrc) {
    return (
      <span
        className={cn("ds-agent-logo-themed", className)}
        data-i7n-component="agent-logo"
        data-i7n-name={trackingId}
        data-kind={kind}
        style={{ width: size, height: size }}
        role="img"
        aria-label={kind}
        {...props}
      >
        <img data-on="light" src={src} alt="" width={size} height={size} />
        <img data-on="dark" src={darkSrc} alt="" width={size} height={size} />
      </span>
    );
  }
  return (
    <img
      className={className}
      data-i7n-component="agent-logo"
      data-i7n-name={trackingId}
      data-kind={kind}
      src={src}
      alt={kind}
      width={size}
      height={size}
      style={{ display: "block" }}
    />
  );
}
