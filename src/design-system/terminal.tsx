/**
 * @source i7n-ui/src/design-system/terminal.tsx
 * @deps @/lib/utils, lucide-react
 * @tracking-component terminal
 */
import type { HTMLAttributes, ReactNode } from "react";
import { Folder, GitBranch } from "lucide-react";
import { cn } from "@/lib/utils";

export interface TerminalGitStatus {
  branch: string;
  staged?: number;
  modified?: number;
  untracked?: number;
  ahead?: number;
  behind?: number;
}

export interface TerminalLine {
  text: ReactNode;
  prompt?: boolean;
  cwd?: string;
  git?: TerminalGitStatus | null;
  ok?: boolean;
  err?: boolean;
  dim?: boolean;
}

export interface TerminalProps extends HTMLAttributes<HTMLDivElement> {
  lines?: TerminalLine[];
  chrome?: boolean;
  title?: string;
  cwd?: string;
  git?: TerminalGitStatus | null;
  /** Required analytics name. Format: `<surface>.<component>.<purpose>` (kebab-case). */
  trackingId: string;
}

function GitPrompt({ status }: { status: TerminalGitStatus }) {
  const changes = (["staged", "modified", "untracked"] as const)
    .filter((key) => (status[key] ?? 0) > 0)
    .map((key) => `${status[key]} ${key}`);
  const sync = [status.ahead ? `↑${status.ahead}` : null, status.behind ? `↓${status.behind}` : null].filter(Boolean);
  const detail = changes.length ? changes.join(" · ") : "clean";

  return (
    <span
      className="ds-terminal-git"
      data-dirty={changes.length > 0}
      aria-label={`Git: ${status.branch}, ${detail}${sync.length ? `, ${sync.join(" ")}` : ""}`}
    >
      <GitBranch size={13} aria-hidden="true" />
      <span className="ds-terminal-git-branch">{status.branch}</span>
      <span className="ds-terminal-git-state">{detail}</span>
      {sync.length > 0 && <span className="ds-terminal-git-sync">{sync.join(" ")}</span>}
    </span>
  );
}

export function Terminal({
  lines = [],
  chrome = false,
  title,
  cwd,
  git,
  className,
  trackingId,
  ...props
}: TerminalProps) {
  return (
    <div
      className={cn("ds-terminal", className)}
      data-i7n-component="terminal"
      data-i7n-name={trackingId}
      {...props}
    >
      {chrome && (
        <div className="ds-terminal-chrome">
          {[0, 1, 2].map((dot) => <span className="ds-terminal-dot" key={dot} />)}
          {title && <span style={{ marginLeft: 8 }}>{title}</span>}
        </div>
      )}
      <div className="ds-terminal-lines">{lines.map((line, index) => {
        const directory = line.cwd ?? cwd;
        const gitStatus = line.git === undefined ? git : line.git;
        const hasContext = line.prompt && (directory || gitStatus);

        return (
          <div className={cn("ds-terminal-entry", line.prompt && "ds-terminal-command")} key={index}>
            {hasContext && (
              <div className="ds-terminal-context">
                {directory && <span className="ds-terminal-directory"><Folder size={13} aria-hidden="true" />{directory}</span>}
                {gitStatus && <GitPrompt status={gitStatus} />}
              </div>
            )}
            <div>
              {line.prompt && <span className="ds-terminal-prompt">$ </span>}
              {line.ok && <span className="ds-terminal-ok">✓ </span>}
              {line.err && <span className="ds-terminal-err">✗ </span>}
              <span className={line.dim ? "ds-terminal-dim" : undefined}>{line.text}</span>
            </div>
          </div>
        );
      })}</div>
    </div>
  );
}
