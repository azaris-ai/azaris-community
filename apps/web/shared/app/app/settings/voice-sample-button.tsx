"use client";

import { Loader2, Play, Square } from "lucide-react";

import { cn } from "@/lib/utils";

/** Play a voice's sample, or stop it; a spinner while it's made. */
export function VoiceSampleButton({
  name,
  status,
  disabled,
  why,
  onToggle,
  className,
}: {
  name: string;
  status: "loading" | "playing" | null;
  disabled?: boolean;
  /** Why it can't be played: "Save its API key to hear it". */
  why?: string;
  onToggle: () => void;
  className?: string;
}) {
  const Icon = status === "loading" ? Loader2 : status === "playing" ? Square : Play;
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onToggle}
      aria-label={disabled && why ? `No sample for ${name}: ${why}` : status ? `Stop sample of ${name}` : `Play sample of ${name}`}
      title={disabled ? why : undefined}
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-40",
        status && "text-primary",
        className,
      )}
    >
      <Icon aria-hidden className={cn("size-3.5", status === "loading" && "animate-spin")} />
    </button>
  );
}
