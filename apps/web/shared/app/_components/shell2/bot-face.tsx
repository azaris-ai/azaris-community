"use client";

import { AgentFace, BotHand, BotLaptop } from "@azaris/ui/agent-face";

import { cn } from "@/lib/utils";
import { agentColor, parseAvatarColor } from "./agent-colors";

// The bot-face avatar. Drawing, motion and gaze tracking live in the shared
// @azaris/ui/agent-face (shared with Azaris Community; its CSS is
// @azaris/ui/theme.css, imported by globals.css). This adapter keeps the
// product's data outside the package: it resolves a stored color value
// (agent-colors.ts — "", "emerald", "letter:…") into the face's tint, and
// owns the Tailwind layout classes.

export { BotHand, BotLaptop };

export function BotFace({
  color,
  className,
  gaze = "pointer",
  working = false,
  needsYou = false,
}: {
  /** Stored color value ("", "emerald", even "letter:…" — resolved here). */
  color?: string;
  /** Size, e.g. "h-10 w-10". The face scales to fill. */
  className?: string;
  /** "pointer": eyes follow the cursor (the shell default). "social": faces
   * glance around and at each other on their own — the landing mock. */
  gaze?: "pointer" | "social";
  /** At its laptop: the head settles a little lower and smaller behind the
   * lid, and the eyes peek over it and read across, instead of following
   * the cursor. */
  working?: boolean;
  /** Its turn waits on the owner: the laptop goes, and the bot raises a
   * hand and waves, eyes on the cursor (the owner). Beats `working`. */
  needsYou?: boolean;
}) {
  const palette = agentColor(parseAvatarColor(color).color);
  const [top, bottom] = palette.bot;
  return (
    <AgentFace
      tint={{ top, bottom, eyes: palette.eyes, edge: palette.edge }}
      className={cn("block", needsYou && "overflow-visible", className)}
      gaze={gaze}
      working={working}
      needsYou={needsYou}
    />
  );
}
