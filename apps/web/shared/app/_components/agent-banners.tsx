"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Archive, Loader2, X } from "lucide-react";

import { Button } from "@/app/_components/ui/button";
import { cn } from "@/lib/utils";
import type { ProviderIssue } from "@/lib/agent-health";

// The strips under the top bar, for what the owner should know before
// writing in this chat.

const TONE_CLASSES: Record<"info" | "warn" | "error", string> = {
  info: "border-amber-500/20 bg-amber-500/[0.06] text-amber-200/90",
  warn: "border-border bg-muted/30 text-muted-foreground",
  error: "border-red-500/25 bg-red-500/[0.07] text-red-300",
};

/** What state the agent is in, when it isn't simply running, and what to do
 * about it. `busy` spins while it is on its way somewhere else. */
export function StatusBanner({
  tone,
  busy = false,
  icon,
  children,
}: {
  tone: "info" | "warn" | "error";
  busy?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div role="status" className={cn("flex items-center gap-2 border-b px-4 py-2 text-[12px]", TONE_CLASSES[tone])}>
      {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" /> : icon}
      <span>{children}</span>
    </div>
  );
}

// The "what's wrong" strip: a classified model-provider failure (out of
// credits, bad key, missing model…) explained in plain English at the top of
// chat — where a user staring at an unresponsive agent actually looks. Stays
// up until a turn succeeds, so the explanation is still there after they
// come back from fixing it elsewhere. An issue that carries a command (a
// banked Codex usage reset) gets a button that runs it through the chat's
// own slash-command path, so the result lands in the transcript. The X on
// the right closes it; how long it stays closed is the caller's to keep.
export function ProviderIssueBanner({
  issue,
  action,
  onCommand,
  onDismiss,
  onCancelAutoContinue,
  cancelBusy,
  cancelError,
}: {
  issue: ProviderIssue;
  /** In place of the issue's own link. */
  action?: ReactNode;
  onCommand?: (text: string) => Promise<void> | void;
  onDismiss?: () => void;
  /** Calls off the automatic continuation issue.autoContinue names. */
  onCancelAutoContinue?: () => void;
  /** The Cancel is on its way / failed (said beside it). */
  cancelBusy?: boolean;
  cancelError?: string | null;
}) {
  const [running, setRunning] = useState(false);
  const command = onCommand ? issue.command : undefined;
  const linkClass = "font-medium underline underline-offset-2 hover:opacity-80";
  // A provider's status page opens beside the chat; app links stay in it.
  const primaryLink = action ?? (!issue.actionHref ? null : /^https?:\/\//.test(issue.actionHref) ? (
    <a href={issue.actionHref} target="_blank" rel="noopener noreferrer" className={linkClass}>
      {issue.actionLabel}
    </a>
  ) : (
    <Link href={issue.actionHref} className={linkClass}>
      {issue.actionLabel}
    </Link>
  ));
  const link = issue.secondary ? (
    <>
      {primaryLink}
      {" · "}
      <Link href={issue.secondary.href} className={linkClass}>
        {issue.secondary.label}
      </Link>
    </>
  ) : (
    primaryLink
  );
  return (
    <div
      className={cn(
        "flex items-start gap-2.5 border-b px-4 py-2.5 text-[12px] leading-5",
        issue.severity === "blocked"
          ? TONE_CLASSES.error
          : issue.code === "routine_usage" || issue.code === "storage_low"
            ? TONE_CLASSES.warn
            : TONE_CLASSES.info,
      )}
      role="alert"
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <span className="font-semibold">{issue.headline}</span>{" "}
        <span className="opacity-90">{issue.detail}</span>{" "}
        {issue.autoContinue && (
          <span className="block font-medium">
            {issue.autoContinue}
            {onCancelAutoContinue && (
              <>
                {" · "}
                <button type="button" onClick={onCancelAutoContinue} disabled={cancelBusy} className={linkClass}>
                  {cancelBusy ? "Cancelling…" : "Cancel"}
                </button>
                {cancelError && <span className="font-normal"> {cancelError}</span>}
              </>
            )}
          </span>
        )}
        {command ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <Button
              size="xs"
              variant="outline"
              disabled={running}
              className="border-current/30 bg-transparent text-inherit hover:bg-current/10 hover:text-inherit"
              onClick={async () => {
                setRunning(true);
                try {
                  await onCommand?.(command.text);
                } finally {
                  setRunning(false);
                }
              }}
            >
              {running && <Loader2 className="size-3 animate-spin" />}
              {command.label}
            </Button>
            {link}
          </div>
        ) : (
          link
        )}
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          title="Dismiss"
          className="-mr-1 shrink-0 rounded p-0.5 opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-current focus-visible:outline-none"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}

// An archived chat open: a slim strip above the transcript says so, with the
// way back into the list. The owner's next message unarchives it as well, and
// the strip goes with it.
export function ArchivedChatBanner({ onUnarchive }: { onUnarchive: () => void }) {
  return (
    <div
      role="status"
      className={cn("flex items-center gap-2 border-b px-4 py-1.5 text-[12px]", TONE_CLASSES.warn)}
    >
      <Archive className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">This chat is archived.</span>
      <Button
        size="xs"
        variant="outline"
        className="bg-transparent text-foreground"
        onClick={onUnarchive}
      >
        Unarchive
      </Button>
    </div>
  );
}
