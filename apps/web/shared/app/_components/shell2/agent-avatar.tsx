"use client";

import type { ReactNode } from "react";

import { avatarUrl } from "@/lib/avatar-url";
import { cn } from "@/lib/utils";
import { agentColor, parseAvatarColor } from "./agent-colors";
import { BotFace, BotHand, BotLaptop } from "./bot-face";

// The one agent avatar. Render precedence: uploaded image > emoji > letter
// tile (color stored as "letter:<id>") > the bot face — the default. The
// color tints the bot's gradient, or the tile behind the letter (and stays
// behind a transparent image); emoji render on the plain tile so glyph
// colors read true. `imageUrl` overrides the derived URL for local previews
// (a picked file's object URL before upload). Children overlay the tile
// un-clipped — the status dot hangs past the corner, so only the face layer
// clips. The bot face needs no clipping (SVG, drawn inside its box).
// `working` sits the agent behind a laptop (bot-face.tsx BotLaptop): the bot
// settles behind it and peeks over; any other avatar gets the same laptop in
// front, its picture, emoji or letter lifted to peek over the lid too.
// `needsYou` (its turn waits on the owner) waves a hand beside it instead.
export function AgentAvatar({
  agent,
  className,
  textClassName,
  imageUrl,
  working = false,
  needsYou = false,
  children,
}: {
  agent: {
    id?: string;
    name: string;
    color?: string;
    emoji?: string;
    avatar_key?: string;
  };
  /** Size + shape of the tile, e.g. "h-10 w-10 rounded-xl". */
  className?: string;
  /** Letter/emoji type size, e.g. "text-sm". */
  textClassName?: string;
  /** Local preview override (object URL of a just-picked file). */
  imageUrl?: string;
  /** The agent has a turn in flight: it works at a laptop. */
  working?: boolean;
  /** Its turn waits on the owner's approval or answer: it waves. Beats
   * `working`. */
  needsYou?: boolean;
  /** Overlay children — the status dot. */
  children?: ReactNode;
}) {
  const palette = agentColor(parseAvatarColor(agent.color).color);
  const src =
    imageUrl ??
    (agent.avatar_key && agent.id
      ? avatarUrl(agent.id, agent.avatar_key)
      : undefined);
  const initial = (agent.name.trim().charAt(0) || "?").toUpperCase();
  const bot =
    !src && !agent.emoji && parseAvatarColor(agent.color).face === "bot";
  const atLaptop = working && !needsYou;
  const peek = cn(
    "transition-transform duration-[450ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] motion-reduce:transition-none",
    needsYou ? "-translate-x-[13%] translate-y-[9%] scale-[0.76]" : atLaptop && "-translate-y-[22%] scale-[0.85]",
  );

  return (
    <div
      className={cn(
        "relative flex shrink-0 items-center justify-center",
        !bot && ["ring-1", palette.tile],
        className,
      )}
    >
      {bot ? (
        <BotFace color={agent.color} working={working} needsYou={needsYou} className="h-full w-full" />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center overflow-hidden rounded-[inherit]">
          {src ? (
            // Plain <img>: the src 302s to a presigned bucket URL, which the
            // Next image optimizer can't follow (no remotePatterns configured).
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={src}
              alt=""
              className={cn("h-full w-full object-cover", peek)}
              draggable={false}
            />
          ) : agent.emoji ? (
            <span className={cn("font-semibold leading-none", textClassName, peek)}>
              {agent.emoji}
            </span>
          ) : (
            <span className={cn("font-semibold", palette.text, textClassName, peek)}>
              {initial}
            </span>
          )}
        </div>
      )}
      {!bot && (atLaptop || needsYou) && (
        <svg
          viewBox="0 0 104 114"
          className={cn("pointer-events-none absolute inset-0 h-full w-full", needsYou && "overflow-visible")}
          aria-hidden
        >
          {needsYou ? <BotHand arm={palette.bot[1]} hand={palette.bot} /> : <BotLaptop />}
        </svg>
      )}
      {children}
    </div>
  );
}
