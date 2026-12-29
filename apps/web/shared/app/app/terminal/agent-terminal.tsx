"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, RefreshCw, TerminalSquare } from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";

export interface TerminalSession {
  /** Sends what was typed. */
  type: (text: string) => void;
  resize: (rows: number, cols: number) => void;
  close: () => void;
}

export interface TerminalStart {
  rows: number;
  cols: number;
  onData: (data: string | Uint8Array) => void;
  /** The session is over; with an error when it broke. */
  onEnd: (error?: Error) => void;
}

type Phase = "idle" | "connecting" | "connected" | "closed";

// AgentTerminal is an interactive command line on the agent's own machine.
// How it reaches that machine is the host's: `open` starts a session.
export function AgentTerminal({
  about,
  ready,
  off,
  starting = "Starting the CLI on your agent's machine…",
  open,
}: {
  /** What this terminal is, under the title. */
  about: React.ReactNode;
  ready: boolean;
  /** Why it is not ready, once that is known. */
  off?: string | null;
  starting?: string;
  open: (start: TerminalStart) => Promise<TerminalSession>;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const live = useRef<{
    term?: import("@xterm/xterm").Terminal;
    fit?: import("@xterm/addon-fit").FitAddon;
    session?: TerminalSession;
  } | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  // Ends the session with the page: a forgotten tab would otherwise hold a
  // PTY (and a Hermes process) open on the machine.
  const leave = useCallback(() => {
    live.current?.session?.close();
    live.current?.term?.dispose();
    live.current = null;
  }, []);

  async function connect() {
    if (!host.current) return;
    leave();
    setPhase("connecting");
    setError(null);
    // What answers after the owner started another one, or left, is dropped.
    const mine: NonNullable<typeof live.current> = (live.current = {});
    const over = (err?: unknown) => {
      if (live.current !== mine) return;
      setError(err ? apiErrorMessage(err, "The terminal connection failed.") : null);
      setPhase("closed");
    };
    try {
      // xterm is imported lazily: it touches `window` at module scope.
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import("@xterm/xterm"),
        import("@xterm/addon-fit"),
      ]);
      if (live.current !== mine) return;
      const t = (mine.term = new Terminal({
        fontFamily:
          'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
        fontSize: 13,
        cursorBlink: true,
        theme: { background: "#0a0a0b", foreground: "#e5e5e5" },
      }));
      const f = (mine.fit = new FitAddon());
      t.loadAddon(f);
      t.open(host.current);
      f.fit();
      // The PTY learns its real size, or full-screen CLI output wraps at 80x24.
      const session = await open({
        rows: t.rows,
        cols: t.cols,
        onData: (data) => t.write(data),
        onEnd: over,
      });
      if (live.current !== mine) return session.close();
      mine.session = session;
      t.onData(session.type);
      setPhase("connected");
      t.focus();
    } catch (err) {
      over(err);
    }
  }

  // Keep the PTY's idea of the size in step with the pane.
  useEffect(() => {
    if (!host.current) return;
    const watch = new ResizeObserver(() => {
      const { term, fit, session } = live.current ?? {};
      if (!term || !fit || !session) return;
      const { rows, cols } = term;
      fit.fit();
      if (term.rows !== rows || term.cols !== cols) session.resize(term.rows, term.cols);
    });
    watch.observe(host.current);
    return () => {
      watch.disconnect();
      leave();
    };
  }, [leave]);

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-6">
      <div className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              Terminal
            </h1>
            <p className="mt-1 max-w-2xl text-[13px] leading-6 text-muted-foreground">{about}</p>
          </div>
          {phase !== "idle" && (
            <button
              type="button"
              onClick={() => void connect()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40"
            >
              <RefreshCw className="size-3.5" />
              Restart session
            </button>
          )}
        </div>

        {!ready && off && (
          <p className="mt-4 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-[12.5px] text-muted-foreground">
            {off}
          </p>
        )}

        <div className="relative mt-4 min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-[#0a0a0b]">
          <div ref={host} className="h-full w-full p-2" />

          {phase === "idle" && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3">
              <TerminalSquare className="size-6 text-muted-foreground/60" />
              <button
                type="button"
                onClick={() => void connect()}
                disabled={!ready}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                Start terminal
              </button>
            </div>
          )}
          {phase === "connecting" && (
            <div role="status" className="absolute inset-0 z-10 flex items-center justify-center gap-2 text-[13px] text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              {starting}
            </div>
          )}
          {phase === "closed" && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[#0a0a0b]/80">
              <p role="status" className="px-6 text-center text-[13px] text-muted-foreground">
                {error ?? "Session ended."}
              </p>
              <button
                type="button"
                onClick={() => void connect()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40"
              >
                <RefreshCw className="size-3.5" />
                Start again
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
