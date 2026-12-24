"use client";
// An interactive terminal (xterm.js), framed like the bundle's Terminal. It
// draws and takes input only; the caller connects it to something.
import { useEffect, useRef } from "react";
import type { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

export type Emulator = Terminal;

export function TerminalEmulator({
  title,
  onReady,
}: {
  title: string;
  // Called with the terminal once it is drawn. It must not change on re-render.
  onReady: (terminal: Emulator) => void;
}) {
  const screen = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let gone = false;
    let close = () => {};
    void Promise.all([import("@xterm/xterm"), import("@xterm/addon-fit"), document.fonts.ready]).then(([xterm, addon]) => {
      const element = screen.current;
      if (gone || !element) return;
      const terminal = new xterm.Terminal({
        cursorBlink: true,
        fontFamily: getComputedStyle(element).getPropertyValue("--font-mono").trim() || "monospace",
        fontSize: 13,
        scrollback: 5000,
        theme: { background: "#0a0a0a", foreground: "#e6e6e6", cursor: "#e6e6e6", selectionBackground: "#2f4a73" },
      });
      const fit = new addon.FitAddon();
      terminal.loadAddon(fit);
      terminal.open(element);
      // Ctrl+C stays an interrupt unless text is selected. Ctrl+Shift+V is left
      // to the browser, which pastes.
      terminal.attachCustomKeyEventHandler((event) => {
        if (!event.ctrlKey || event.altKey || event.metaKey) return true;
        if (event.code === "KeyV" && event.shiftKey) return false;
        if (event.code !== "KeyC" || !(event.shiftKey || terminal.hasSelection())) return true;
        event.preventDefault();
        if (event.type === "keydown") {
          document.execCommand("copy");
          terminal.clearSelection();
        }
        return false;
      });
      // A hidden terminal has no size to fit to.
      const resize = () => element.offsetWidth && fit.fit();
      const observer = new ResizeObserver(resize);
      observer.observe(element);
      resize();
      close = () => {
        observer.disconnect();
        terminal.dispose();
      };
      onReady(terminal);
    });
    return () => {
      gone = true;
      close();
    };
  }, [onReady]);
  return (
    <div className="ds-terminal" data-i7n-name="operation-log.terminal.ssh">
      <div className="ds-terminal-chrome flex-wrap">
        {[0, 1, 2].map((dot) => (
          <span className="ds-terminal-dot" key={dot} />
        ))}
        <span className="min-w-0 break-words" style={{ marginLeft: 8 }}>
          {title}
        </span>
      </div>
      <div className="h-[calc(100dvh-18rem)] min-h-80 p-2">
        <div ref={screen} className="size-full overflow-hidden" />
      </div>
    </div>
  );
}
