"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Claude-style activity word: a soft gradient sweeps across the text while
 * the agent works. Shared by the chat's status line ("Running terminal") and
 * the sidebar's "Working…". `className` replaces the default sizing outright. `tone`
 * "amber" is the sidebar's "Needs you": the approval card's amber with the
 * same light passing through it. `quiet` keeps a screen reader from saying
 * it again at every change: a clock that runs for hours. */
const SWEEPS = {
  muted: "linear-gradient(90deg, var(--muted-foreground) 35%, var(--foreground) 50%, var(--muted-foreground) 65%)",
  amber: "linear-gradient(90deg, #fbbf24 35%, #fff4d1 50%, #fbbf24 65%)",
};

export function ShimmerText({
  children,
  className = "py-1 text-[13px] font-medium",
  tone = "muted",
  quiet = false,
}: {
  children: ReactNode;
  className?: string;
  tone?: keyof typeof SWEEPS;
  quiet?: boolean;
}) {
  return (
    <span
      aria-live={quiet ? "off" : "polite"}
      className={cn(
        "inline-block bg-[length:200%_100%] bg-clip-text text-transparent [animation:text-shimmer_2.2s_linear_infinite]",
        className,
      )}
      style={{ backgroundImage: SWEEPS[tone] }}
    >
      {children}
    </span>
  );
}
