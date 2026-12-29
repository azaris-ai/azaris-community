"use client";

// Web chat continuations (lib/chat-resume.ts): the line above a reply the
// platform continued by itself, and the strip that says a turn cut off by a
// restart will pick up once the agent is back.

import { RotateCw } from "lucide-react";

import { cn } from "@/lib/utils";

/** The short line above a continued reply. */
export function ResumedNotice({ text }: { text: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
      <RotateCw className="size-3 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

/** A turn cut off by a restart, waiting for the agent to come back. */
export function RestartResumeStrip({
  onCancel,
  busy,
  error,
}: {
  onCancel?: () => void;
  /** The Cancel is on its way / failed (said beside it). */
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <div
      role="status"
      className={cn("flex items-center gap-2 border-b px-4 py-1.5 text-[12px]", "border-border bg-muted/30 text-foreground")}
    >
      <RotateCw className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        Your agent restarted. It will pick up where it left off once it&apos;s back.
        {onCancel && (
          <>
            {" · "}
            <button
              type="button"
              onClick={onCancel}
              disabled={busy}
              className="font-medium underline underline-offset-2 hover:opacity-80"
            >
              {busy ? "Cancelling…" : "Cancel"}
            </button>
            {error && <span className="text-muted-foreground"> {error}</span>}
          </>
        )}
      </span>
    </div>
  );
}
