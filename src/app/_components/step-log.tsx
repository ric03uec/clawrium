// The log of one operation: one line per step with its time and, under the step
// that failed or warned, why. The server records the results; nothing here is
// guessed from the text.
import { LoaderCircle } from "lucide-react";
import { Terminal } from "@/design-system/terminal";

export type LogEntry = { text: string; result?: string; detail?: string; at?: string };

const clock = (at?: string) =>
  at ? new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";

export function StepLog({ entries, title }: { entries?: LogEntry[]; title: string }) {
  return (
    <Terminal
      trackingId="operation-log.terminal.steps"
      chrome
      title={title}
      lines={(entries?.length ? entries : [{ text: "No log lines yet." } as LogEntry]).map((entry) => ({
        ok: entry.result === "succeeded",
        err: entry.result === "failed",
        text: (
          <span data-result={entry.result || undefined}>
            {entry.result === "warning" && (
              <span style={{ color: "#e0a526" }} role="img" aria-label="Warning">
                ⚠{" "}
              </span>
            )}
            {entry.result === "running" && (
              <LoaderCircle className="mr-1 inline size-3.5 animate-spin" role="img" aria-label="Running" />
            )}
            <span className="ds-terminal-dim">{clock(entry.at)} </span>
            {entry.text}
            {entry.detail && (
              <span className="block pl-4" style={{ color: entry.result === "failed" ? "var(--destructive)" : "#e0a526" }}>
                {entry.detail}
              </span>
            )}
          </span>
        ),
      }))}
    />
  );
}
