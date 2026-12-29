"use client";

// Speak as a call on the chat: a small pill at the top of the conversation
// while the call is on, with the agent's face, what the call is doing and how
// long it has run, and the call's buttons: full screen (the call carrying on
// there), the agent's voice on or off, the microphone, and hang up.
// Everything said lands in the transcript under it; the pill only says
// where the call is.

import { useEffect, useState } from "react";
import { Maximize2, Mic, MicOff, Phone, PhoneOff, Volume2, VolumeX, Zap } from "lucide-react";

import { AgentAvatar } from "@/app/_components/shell2/agent-avatar";
import { useSpokenLevel } from "./use-spoken-level";
import { formatDictationClock } from "@/lib/dictation-clock";
import { SPEAK_BLUE, useSpeakPalette } from "@/lib/speak-palette";
import { cn } from "@/lib/utils";

export type CallPhase = "connecting" | "listening" | "muted" | "thinking" | "speaking" | "paused";

const PHASE_LABEL: Record<CallPhase, string> = {
  connecting: "Connecting…",
  listening: "Listening",
  muted: "Muted",
  thinking: "Thinking…",
  speaking: "Speaking",
  paused: "Call paused",
};

function useCallClock(since: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  return formatDictationClock(since === null ? 0 : (now - since) / 1000);
}

export function CallPill({
  agent,
  phase,
  muted,
  since,
  note,
  error,
  canSend,
  onSend,
  onToggleMute,
  speakerOff = false,
  onToggleSpeaker,
  onExpand,
  onResume,
  onEnd,
  quickReplies = false,
  onOpenSettings,
}: {
  agent: { id?: string; name: string; color?: string; emoji?: string; avatar_key?: string };
  phase: CallPhase;
  /** The microphone is muted. Its own prop, not the phase: the agent's turn
   * reads as speaking or thinking whether or not the caller is muted, and
   * the button must still say which it is. */
  muted: boolean;
  /** When the call started (ms), for its clock; null before it has. */
  since: number | null;
  /** What the agent is waiting on or doing, when it says ("Waiting for you — say yes or no"). */
  note?: string;
  /** Why the call paused, when it says. */
  error?: string | null;
  /** "Send" shows when replies wait for a press (Settings → Preferences). */
  canSend: boolean;
  onSend: () => void;
  onToggleMute: () => void;
  /** The agent's voice is off: replies only stream into the chat. */
  speakerOff?: boolean;
  /** Absent, no speaker button. */
  onToggleSpeaker?: () => void;
  /** Opens the call full screen (Azaris mode). Absent, no button. */
  onExpand?: () => void;
  onResume: () => void;
  onEnd: () => void;
  /** The agent's voice replies are Quick replies (Settings → Voice): the pill
   * says so, so a shallower answer isn't a surprise. */
  quickReplies?: boolean;
  /** Opens the agent's voice settings over the chat, the call carrying on:
   * the face, the name and "⚡ Quick" all lead there. Absent, they're not buttons. */
  onOpenSettings?: () => void;
}) {
  const clock = useCallClock(phase === "paused" || phase === "connecting" ? null : since);
  const paused = phase === "paused";
  // One line under the name, and on a phone it is narrow: the most useful
  // thing goes there. Why the call paused, or what the agent is waiting on,
  // says more than the phase word, which the face and buttons show anyway.
  const line = paused ? (error ?? PHASE_LABEL.paused) : (note ?? PHASE_LABEL[phase]);
  const showClock = since !== null && !paused && phase !== "connecting";
  // The face and what the call is doing. With onOpenSettings they are one
  // button onto the agent's voice settings.
  const lead = (
    <>
      <CallFace agent={agent} phase={phase} muted={muted} />
      <div className="min-w-0 pr-1" aria-live="polite">
        <div className="truncate text-[13px] font-medium leading-tight text-foreground">{agent.name}</div>
        <div
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-[11.5px] leading-tight tabular-nums",
            paused ? "text-amber-400" : "text-muted-foreground",
          )}
        >
          <span className="min-w-0 max-w-60 truncate" title={line}>
            {line}
          </span>
          {quickReplies && !paused && (
            <span
              title="Quick replies: faster, but thinks less deeply"
              className="flex shrink-0 items-center gap-0.5 text-amber-300/90"
            >
              <Zap className="size-3" aria-hidden />
              <span className="max-[399px]:hidden">Quick</span>
            </span>
          )}
          {/* A small phone has room for the words or the clock, and the
              words matter more (Grok hides its call clock on phones too). */}
          {showClock && <span className="shrink-0 text-muted-foreground/60 max-[399px]:hidden">· {clock}</span>}
        </div>
      </div>
    </>
  );
  return (
    <div className="pointer-events-none flex shrink-0 justify-center px-3 pb-1 pt-2">
      <div
        role="group"
        aria-label={`Call with ${agent.name}`}
        data-testid="call-pill"
        data-phase={phase}
        className="pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full max-[399px]:gap-1.5 border border-border bg-card/95 p-1.5 shadow-lg shadow-black/30 backdrop-blur animate-fade-in motion-reduce:animate-none"
      >
        {onOpenSettings ? (
          <button
            type="button"
            onClick={onOpenSettings}
            aria-label={`${agent.name}'s voice settings`}
            title="Voice settings"
            className="-m-0.5 flex min-w-0 items-center gap-2.5 rounded-full p-0.5 text-left transition-colors hover:bg-muted-foreground/10 max-[399px]:gap-1.5"
          >
            {lead}
          </button>
        ) : (
          lead
        )}
        {canSend && !paused && (
          <button
            type="button"
            onClick={onSend}
            className="h-9 shrink-0 rounded-full bg-primary px-3.5 text-[12.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Send
          </button>
        )}
        {onExpand && (
          <button
            type="button"
            onClick={onExpand}
            aria-label="Open Azaris mode"
            title="Open Azaris mode — the call carries on full screen"
            className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted-foreground/15 text-foreground transition-colors hover:bg-muted-foreground/25 max-[399px]:size-8"
          >
            <Maximize2 className="size-[17px]" />
          </button>
        )}
        {onToggleSpeaker && !paused && (
          <button
            type="button"
            onClick={onToggleSpeaker}
            aria-pressed={speakerOff}
            aria-label={speakerOff ? `Turn ${agent.name}'s voice on` : `Mute ${agent.name}'s voice`}
            title={speakerOff ? `Turn ${agent.name}'s voice on` : `Mute ${agent.name}'s voice`}
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full transition-colors max-[399px]:size-8",
              speakerOff
                ? "bg-foreground text-background hover:bg-foreground/90"
                : "bg-muted-foreground/15 text-foreground hover:bg-muted-foreground/25",
            )}
          >
            {speakerOff ? <VolumeX className="size-[18px]" /> : <Volume2 className="size-[18px]" />}
          </button>
        )}
        {paused ? (
          <button
            type="button"
            onClick={onResume}
            aria-label="Resume the call"
            title="Resume the call"
            className="flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full bg-emerald-600 px-3.5 text-[12.5px] font-medium text-white transition-colors hover:bg-emerald-500 max-sm:w-9 max-sm:px-0"
          >
            <Phone className="size-4" />
            {/* A phone keeps the room for why it paused. */}
            <span className="max-sm:sr-only">Resume</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={muted}
            aria-label={muted ? "Unmute" : "Mute"}
            title={muted ? "Unmute" : "Mute"}
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 max-[399px]:size-8",
              muted
                ? "bg-foreground text-background hover:bg-foreground/90"
                : "bg-muted-foreground/15 text-foreground hover:bg-muted-foreground/25",
            )}
          >
            {muted ? <MicOff className="size-[18px]" /> : <Mic className="size-[18px]" />}
          </button>
        )}
        <button
          type="button"
          onClick={onEnd}
          aria-label="Hang up"
          title="Hang up"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive text-white transition-colors hover:bg-destructive/90 max-[399px]:size-8"
        >
          <PhoneOff className="size-[18px]" />
        </button>
      </div>
    </div>
  );
}

/**
 * The agent's face in an orb, saying what the call is doing without words:
 * the orb's ring swells with the agent's voice while it speaks, turns while
 * it thinks, and breathes softly while it listens. The face sits inside the
 * orb with room around it (the ring went round the agent,
 * not across it), whatever the avatar is: the bot, a photo, an emoji or a
 * letter. Muted puts a slashed mic on the orb's corner.
 */
function CallFace({
  agent,
  phase,
  muted,
}: {
  agent: { id?: string; name: string; color?: string; emoji?: string; avatar_key?: string };
  phase: CallPhase;
  muted: boolean;
}) {
  const speaking = phase === "speaking";
  // Its own component's state, so only the face redraws every frame.
  const level = useSpokenLevel(speaking ? "talking" : "idle");
  // The ring in the agent's own colour when this browser has Speak's
  // "Agent colours" on; the app's accent otherwise, and for blue.
  const palette = useSpeakPalette(agent.color);
  const ring = palette === SPEAK_BLUE ? "var(--primary)" : palette.hex;
  return (
    <div className="relative size-10 shrink-0 max-[399px]:size-9" data-testid="call-face">
      {phase === "thinking" || phase === "connecting" ? (
        <span
          aria-hidden
          className="absolute -inset-[3px] rounded-full motion-safe:animate-spin"
          style={{
            background: `conic-gradient(from 0deg, transparent 0 55%, ${ring} 100%)`,
            animationDuration: "1.1s",
          }}
        />
      ) : null}
      <span
        aria-hidden
        className={cn(
          "absolute inset-0 rounded-full transition-[box-shadow] duration-100",
          phase === "listening" && "motion-safe:animate-chat-load-breathe",
        )}
        style={{
          boxShadow: speaking
            ? `0 0 0 ${2 + level * 5}px color-mix(in oklab, ${ring} ${35 + level * 40}%, transparent)`
            : phase === "listening"
              ? `0 0 0 2px color-mix(in oklab, ${ring} 45%, transparent)`
              : "none",
        }}
      />
      <div className="relative flex size-full items-center justify-center rounded-full bg-background ring-1 ring-border">
        <AgentAvatar
          agent={agent}
          className="size-7 rounded-full max-[399px]:size-[25px]"
          textClassName="text-[14px]"
        />
      </div>
      {muted && phase !== "paused" && (
        <span className="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-foreground text-background ring-2 ring-card">
          <MicOff className="size-2.5" />
        </span>
      )}
    </div>
  );
}
