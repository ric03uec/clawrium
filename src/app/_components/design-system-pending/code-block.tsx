"use client";

// Highlighted bash in the bundle's Terminal, with a Copy button in its corner
// and a height limit that scrolls inside the rounded frame.

import { useState } from "react";
import { Button } from "@/design-system/button";
import { Terminal } from "@/design-system/terminal";
import { cn } from "@/lib/utils";
import { bashLines, type BashTokenKind } from "./bash-tokens";

const tones: Record<BashTokenKind, string> = {
  comment: "ds-terminal-dim",
  string: "text-[var(--success)]",
  variable: "text-[var(--blue-500)]",
  keyword: "text-[var(--blue-cyan)]",
};

export function CodeBlock({
  code,
  title,
  onCopyError,
  className,
  trackingId,
  ...props
}: {
  code: string;
  title?: string;
  onCopyError?: () => void;
  className?: string;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
  "data-testid"?: string;
}) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      onCopyError?.();
    }
  }
  return (
    <div
      className={cn("relative min-w-0", className)}
      data-i7n-name={trackingId}
    >
      <Terminal
        trackingId="code-block.terminal.code"
        chrome
        title={title}
        className="[&_.ds-terminal-chrome]:pr-24 [&_.ds-terminal-lines]:max-h-64 [&_.ds-terminal-lines]:overflow-y-scroll [&_.ds-terminal-lines]:[scrollbar-color:var(--muted-foreground)_transparent]"
        lines={bashLines(code.replace(/\n$/, "")).map((tokens) => ({
          text: tokens.length
            ? tokens.map((token, index) => (
                <span
                  key={index}
                  className={token.kind && tones[token.kind]}
                  data-token={token.kind}
                >
                  {token.text}
                </span>
              ))
            : " ",
        }))}
        {...props}
      />
      <Button
        trackingId="code-block.button.copy"
        type="button"
        variant="outline"
        size="sm"
        className="absolute top-1 right-2"
        onClick={() => void copy()}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}
