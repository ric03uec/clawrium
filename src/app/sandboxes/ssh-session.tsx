"use client";
// One SSH terminal to a sandbox on a host, over a WebSocket to this server.
// Unmounting it ends the session.
import { useEffect, useRef, useState } from "react";
import { TerminalEmulator, type Emulator } from "@/app/_components/design-system-pending/terminal-emulator";
import { Button } from "@/design-system/button";

type State = "idle" | "connecting" | "connected" | "disconnected";

const labels: Record<State, string> = {
  idle: "Not connected",
  connecting: "Connecting…",
  connected: "Connected",
  disconnected: "Disconnected",
};

export function SshSession({
  sandbox,
  host,
  title,
  connect,
  onLive,
}: {
  sandbox: string;
  host: string;
  title: string;
  // Whether opening it was itself the request to connect.
  connect: boolean;
  onLive: (live: boolean) => void;
}) {
  const [terminal, setTerminal] = useState<Emulator | null>(null);
  const [attempt, setAttempt] = useState(connect ? 1 : 0);
  const [attempts, setAttempts] = useState(connect ? 1 : 0);
  // What the latest attempt has come to; an earlier attempt's result is ignored.
  const [result, setResult] = useState<{ attempt: number; state: State; reason: string }>({ attempt: 0, state: "idle", reason: "" });
  const state: State = !attempt ? (result.state === "disconnected" ? "disconnected" : "idle") : result.attempt === attempt ? result.state : "connecting";
  const live = state === "connecting" || state === "connected";
  const section = useRef<HTMLDivElement>(null);

  useEffect(() => {
    onLive(live);
    return () => onLive(false);
  }, [live, onLive]);

  useEffect(() => {
    if (!terminal || !attempt) return;
    terminal.reset();
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(
      `${scheme}://${location.host}/api/sandboxes/${encodeURIComponent(sandbox)}/terminal?host=${encodeURIComponent(host)}&cols=${terminal.cols}&rows=${terminal.rows}`,
    );
    socket.binaryType = "arraybuffer";
    let opened = false;
    let reason = "";
    const send = (data: string | Uint8Array<ArrayBuffer>) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    };
    const resize = (cols: number, rows: number) => send(JSON.stringify({ type: "resize", cols, rows }));
    const listeners = [
      terminal.onData((data) => send(new TextEncoder().encode(data))),
      terminal.onBinary((data) => send(Uint8Array.from(data, (c) => c.charCodeAt(0)))),
      terminal.onResize(({ cols, rows }) => resize(cols, rows)),
    ];
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") {
        terminal.write(new Uint8Array(event.data as ArrayBuffer));
        return;
      }
      const message = JSON.parse(event.data) as { type: string; reason?: string };
      if (message.type === "closed") reason = message.reason ?? "";
      if (message.type === "connected") {
        opened = true;
        resize(terminal.cols, terminal.rows);
        setResult({ attempt, state: "connected", reason: "" });
        section.current?.scrollIntoView({ block: "nearest" });
        terminal.focus();
      }
    };
    socket.onclose = () =>
      setResult({
        attempt,
        state: "disconnected",
        reason:
          reason ||
          (opened
            ? "The connection to the server was lost."
            : "The terminal could not be opened. Check that the sandbox is installed on this host and that fewer than 4 terminals are open."),
      });
    return () => {
      listeners.forEach((listener) => listener.dispose());
      socket.onmessage = null;
      socket.onclose = null;
      socket.close(1000);
    };
  }, [terminal, attempt, sandbox, host]);

  const open = () => {
    setAttempts(attempts + 1);
    setAttempt(attempts + 1);
  };
  const disconnect = () => {
    // Attempt 0 closes the socket; the screen keeps what it showed.
    setAttempt(0);
    setResult({ attempt: 0, state: "disconnected", reason: "Disconnected." });
  };
  return (
    <div ref={section} className="grid scroll-mb-4 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="min-w-0 text-sm">
          <strong>{labels[state]}</strong>
          {state === "disconnected" && <span className="text-muted-foreground"> — {result.reason}</span>}
        </p>
        {live ? (
          <Button trackingId="sandboxes.ssh.disconnect" size="sm" variant="outline" onClick={disconnect}>
            Disconnect
          </Button>
        ) : (
          <Button trackingId="sandboxes.ssh.connect" size="sm" variant="outline" disabled={!terminal} onClick={open}>
            {state === "disconnected" ? "Reconnect" : "Connect"}
          </Button>
        )}
      </div>
      <TerminalEmulator title={title} onReady={setTerminal} />
      <p className="text-xs text-muted-foreground">
        Copy with Ctrl+Insert or the right-click menu (Cmd+C on a Mac). Paste with Ctrl+Shift+V or Shift+Insert. Closes after 30 minutes without input.
      </p>
    </div>
  );
}
