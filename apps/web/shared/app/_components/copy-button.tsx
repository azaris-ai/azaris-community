"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, X } from "lucide-react";

import { copyText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";

// One copy control for the chat: the message row and every code block. It
// always answers the press — "Copied" or "Couldn't copy" — and stays
// visible where there is no hover to reveal it (phones, tablets).

type State = "idle" | "copied" | "failed";

export function CopyButton({
  text,
  getText,
  label = "Copy",
  iconOnly = false,
  className,
}: {
  /** The text to copy, when known up front. */
  text?: string;
  /** Resolves the text at press time (a code block reads its own DOM). */
  getText?: () => string;
  label?: string;
  /** Icon-only, with the label as the accessible name and tooltip. */
  iconOnly?: boolean;
  className?: string;
}) {
  const [state, setState] = useState<State>("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = useCallback(async () => {
    const value = getText ? getText() : (text ?? "");
    const ok = await copyText(value);
    setState(ok ? "copied" : "failed");
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setState("idle"), ok ? 1500 : 2500);
  }, [getText, text]);

  const caption = state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : label;
  const Icon = state === "copied" ? Check : state === "failed" ? X : Copy;
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title={caption}
      aria-label={iconOnly ? caption : undefined}
      aria-live="polite"
      className={cn(
        "flex items-center gap-1 rounded-md text-muted-foreground/70 transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        iconOnly ? "size-7 justify-center" : "px-1.5 py-0.5 text-[11px]",
        state === "failed" && "text-red-400 hover:text-red-400",
        state === "copied" && "text-emerald-400 hover:text-emerald-400",
        className,
      )}
    >
      <Icon className={iconOnly ? "size-3.5" : "size-3"} />
      {!iconOnly && caption}
    </button>
  );
}
