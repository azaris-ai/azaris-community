"use client";

// The voice layer's chrome on top of the Chat conversation: a small orb
// that tracks the voice state, the live transcription of what is being
// said right now, and the Start / Stop / Finished speaking controls. The
// conversation itself (history, replies, cards, composer) is Chat's.
//
// Two faces of the same control. In the plain layout it is an ordinary
// toolbar row with the orb. In the cockpit (orb=false: the stage draws its
// own orb above) it is the old voice console's header: the VOICE LINK
// readout with its status word, the live line, and the bracketed START. The
// phone's cockpit (compact) stacks the three so Start and Stop are wide
// enough for a thumb.

import { Mic, MicOff, Square } from "lucide-react";

import { cn } from "@/lib/utils";
import { HUD_AMBER, HUD_ICE, HudButton } from "./azaris-hud";
import { AzarisOrb, type AzarisState } from "./azaris-orb";
import type { VoiceStatus } from "./voice-status";

const STATUS_LABEL: Record<VoiceStatus, string> = {
  off: "Voice off",
  connecting: "Connecting",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};

const HUD_STATUS: Record<VoiceStatus, string> = {
  off: "STANDBY",
  connecting: "CONNECTING",
  listening: "LISTENING",
  thinking: "PROCESSING",
  speaking: "RESPONDING",
};

const VOICE_TO_ORB: Record<VoiceStatus, AzarisState> = {
  off: "idle",
  connecting: "idle",
  listening: "idle",
  thinking: "thinking",
  speaking: "talking",
};


/** A live transcript keeps its newest words in view on the phone's two lines. */
const LIVE_TAIL = 140;

export function waitHint(turnWaitMs: number): string {
  if (turnWaitMs === 0) return "Press Finished speaking to send each turn.";
  if (turnWaitMs < 0) return "Replies as soon as speech recognition hears you stop.";
  return `Replies ${turnWaitMs / 1000}s after you pause.`;
}

export function VoiceBar({
  supported,
  unsupported = "This browser can't listen here.",
  status,
  interim,
  userText,
  activityText,
  error,
  onStart,
  onStop,
  onFinishSpeaking,
  turnWaitMs,
  orb = true,
  compact = false,
}: {
  supported: boolean;
  /** Why voice can't be used. */
  unsupported?: string;
  status: VoiceStatus;
  interim: string;
  userText: string;
  activityText?: string;
  error: string | null;
  onStart: () => void;
  onStop: () => void;
  onFinishSpeaking: () => void;
  turnWaitMs: number;
  /** The cockpit draws its own, much larger orb directly above this bar. */
  orb?: boolean;
  /** The phone's cockpit (with orb=false): stacked, thumb-sized buttons, and
   * the top right corner left for the drawer's toggle. */
  compact?: boolean;
}) {
  const active = status !== "off";
  const live = interim || (status === "thinking" ? userText : "");
  // Connecting, speech would be lost: no invitation until the link hears.
  const idleLine = !supported
    ? unsupported
    : error ??
      (status === "connecting"
        ? "One moment before you speak…"
        : active
          ? "Say something…"
          : "Press Start and speak. Voice continues this conversation.");
  const badge = (
    <div className="flex shrink-0 items-center gap-2" style={{ fontSize: 9.5, letterSpacing: "0.28em" }}>
      <span
        aria-hidden
        className={cn("size-1.5", active && "animate-[azaris-pulse_1.4s_ease-in-out_infinite]")}
        style={{
          background: active ? HUD_AMBER : "rgb(var(--hud-rgb, 76 195 255) / 0.4)",
          boxShadow: active ? `0 0 8px ${HUD_AMBER}` : "none",
        }}
      />
      <span style={{ color: active ? HUD_AMBER : "rgb(var(--hud-rgb, 76 195 255) / 0.7)", fontWeight: 600 }}>
        VOICE LINK · {HUD_STATUS[status]}
      </span>
    </div>
  );
  const liveColor = live ? (interim ? "rgba(223,241,255,0.7)" : "#dff1ff") : error && supported ? HUD_AMBER : "rgb(var(--hud-ice-rgb, 174 230 255) / 0.5)";

  if (!orb && compact) {
    // Only what earns the room: what the agent is doing or the wait, what is
    // being said, a problem. Nothing at rest, so the orb keeps its space.
    const note = activityText || (status === "listening" && !interim ? waitHint(turnWaitMs) : "");
    const line = live
      ? live.length > LIVE_TAIL
        ? `…${live.slice(-LIVE_TAIL)}`
        : live
      : !supported
        ? unsupported
        : (error ?? "");
    const wide = { minHeight: 44, justifyContent: "center", fontSize: 12 } as const;
    return (
      <div className="flex shrink-0 flex-col gap-2.5 px-3.5 pb-3.5 pt-2.5" data-testid="voice-bar">
        <div className="flex min-h-9 items-center pr-12">{badge}</div>
        {(note || line) && (
          <div className="min-w-0">
            {note && (
              <div className="truncate" style={{ fontSize: 10, letterSpacing: "0.04em", color: activityText ? HUD_AMBER : "rgb(var(--hud-ice-rgb, 174 230 255) / 0.55)" }}>
                {note}
              </div>
            )}
            {line && (
              <div className="line-clamp-2 break-words" style={{ fontSize: 12.5, color: liveColor }}>
                {line}
              </div>
            )}
          </div>
        )}
        <div className="flex gap-2.5">
          {/* Finished speaking takes the width; Stop keeps a thumb's. */}
          {status === "listening" && (
            <HudButton onClick={onFinishSpeaking} disabled={!interim.trim()} className="min-w-0 flex-1" style={wide}>
              Finished speaking
            </HudButton>
          )}
          <HudButton
            tone={active ? "amber" : "blue"}
            strong
            onClick={active ? onStop : onStart}
            disabled={!supported}
            aria-label={active ? "Stop voice" : "Start voice"}
            className={status === "listening" ? "w-28 shrink-0" : "flex-1"}
            style={{ ...wide, color: active ? HUD_AMBER : HUD_ICE }}
          >
            {active ? <Square className="size-3 fill-current" /> : <Mic className="size-3.5" />}
            {active ? "Stop" : "Start"}
          </HudButton>
        </div>
      </div>
    );
  }

  if (!orb) {
    // The cockpit's voice link row.
    return (
      <div className="shrink-0 px-3.5 py-2" data-testid="voice-bar">
        <div className="flex items-center gap-4">
          {badge}
          <div className="min-w-0 flex-1">
            {(activityText || (status === "listening" && !interim)) && (
              <div className="truncate" style={{ fontSize: 10, letterSpacing: "0.04em", color: activityText ? HUD_AMBER : "rgb(var(--hud-ice-rgb, 174 230 255) / 0.55)" }}>
                {activityText || waitHint(turnWaitMs)}
              </div>
            )}
            <div className="truncate" style={{ fontSize: 12.5, color: liveColor }}>
              {live || idleLine}
            </div>
          </div>
          {status === "listening" && (
            <HudButton onClick={onFinishSpeaking} disabled={!interim.trim()}>
              Finished speaking
            </HudButton>
          )}
          <HudButton
            tone={active ? "amber" : "blue"}
            strong
            onClick={active ? onStop : onStart}
            disabled={!supported}
            aria-label={active ? "Stop voice" : "Start voice"}
            style={{ color: active ? HUD_AMBER : HUD_ICE }}
          >
            {active ? <Square className="size-2.5 fill-current" /> : <Mic className="size-3" />}
            {active ? "Stop" : "Start"}
          </HudButton>
        </div>
      </div>
    );
  }

  return (
    <div className="shrink-0 border-b border-border/60 bg-card/60 px-3 py-2" data-testid="voice-bar">
      <div className="flex items-center gap-3">
        <div className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-full bg-black">
          <AzarisOrb state={VOICE_TO_ORB[status]} size={56} particleCount={220} intensity={active ? 70 : 35} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[12px]">
            <span className={cn("font-medium", active ? "text-foreground" : "text-muted-foreground")}>
              {STATUS_LABEL[status]}
            </span>
            <span className="truncate text-muted-foreground">
              {status === "listening" && !interim ? waitHint(turnWaitMs) : activityText || ""}
            </span>
          </div>
          <div className={cn("truncate text-[13px]", interim ? "text-foreground/70" : "text-foreground")}>
            {live || <span className="text-muted-foreground">{idleLine}</span>}
          </div>
        </div>
        {status === "listening" && (
          <button
            type="button"
            onClick={onFinishSpeaking}
            disabled={!interim.trim()}
            className="shrink-0 rounded-md border border-border px-3 py-1.5 text-[12px] text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            Finished speaking
          </button>
        )}
        <button
          type="button"
          onClick={active ? onStop : onStart}
          disabled={!supported}
          aria-label={active ? "Stop voice" : "Start voice"}
          className={cn(
            "flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-40",
            active ? "bg-destructive/10 text-destructive" : "bg-primary text-primary-foreground",
          )}
        >
          {active ? <Square className="size-3.5" /> : <Mic className="size-3.5" />}
          {active ? "Stop" : "Start"}
        </button>
        {!supported && <MicOff className="size-4 text-muted-foreground" />}
      </div>
    </div>
  );
}
