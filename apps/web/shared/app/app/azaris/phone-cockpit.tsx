"use client";

// Speak on a phone: the desktop cockpit (azaris-surface.tsx) folded onto a
// portrait screen, a full-screen voice screen with the orb rather than the
// chat with a voice bar. It takes the whole screen (the frame hides its own
// parts for it) and carries its own way out, EXIT, back to Chat.
//
// Top to bottom: the identity, badge and clock; the voice link's readouts,
// the orb in its rings at nearly the screen's width, and the reply's
// waveform; and the console — the voice link with thumb-sized Start / Stop,
// and the conversation in a drawer that only its toggle opens (a phone has
// no pointer to hover with). The open drawer pushes the orb up and shrinks
// it rather than covering it, so the orb stays in view while the transcript
// is read. The desktop's rails have no room here.
// A tap on the orb starts or stops the voice link, as the console's button
// does.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";

import { speakPaletteVars, useSpeakPalette } from "@/lib/speak-palette";

import {
  CompassRing,
  CornerBrackets,
  GridBackdrop,
  HUD_AMBER,
  HUD_BLUE,
  HUD_DIM,
  HUD_ICE,
  HUD_MONO,
  RingDial,
  Scanlines,
  Waveform,
  formatTime,
} from "./azaris-hud";
import { AzarisOrb, type AzarisState, type OrbPalette } from "./azaris-orb";
import {
  ConsoleToggle,
  LINK_BADGE,
  ORB_TO_STATUS,
  PanelCorners,
  formatSession,
  useEscToExit,
  type Readout,
} from "./azaris-surface";
import type { VoiceStatus } from "./voice-status";

const WAVE_H = 26;
/** Everything in the orb's band that is not the ring: the readouts (3
 * lines), the waveform, the gaps, and room for the corner brackets. */
const FURNITURE = 40 + WAVE_H + 16 + 32;
/** The smallest ring the readouts and the waveform go with. */
const FULL_RING_MIN = 240;
/** Below this the ring alone is not worth drawing. */
const ALONE_RING_MIN = 90;
/** Below this the compass's bearings crowd each other, so the rings are
 * drawn at it and scaled down whole. */
const DRAWN_MIN = 260;
const RING_MAX = 640;
/** The console's inset from the stage's foot. */
const CONSOLE_BOTTOM = 6;
/** The strip's height until it has been measured. */
const STRIP_GUESS = 112;
const EASE = "220ms ease";

export type PhoneOrbLayout = { mode: "full" | "alone"; ring: number } | { mode: "none"; ring: 0 };

/**
 * The orb's band, given the room above the console: the ring as large as
 * the band allows with the readouts over it and the waveform under it; the
 * ring alone when the drawer has taken most of the height; nothing once the
 * drawer (over a raised keyboard) has taken nearly all of it.
 */
export function phoneOrbLayout(width: number, height: number): PhoneOrbLayout {
  // The compass's ticks end short of the ring's frame, so it can run
  // nearly edge to edge.
  const full = Math.round(Math.min(width - 8, height - FURNITURE, RING_MAX));
  if (full >= FULL_RING_MIN) return { mode: "full", ring: full };
  const alone = Math.round(Math.min(width - 32, height - 24));
  if (alone >= ALONE_RING_MIN) return { mode: "alone", ring: alone };
  return { mode: "none", ring: 0 };
}

/** The open console, strip included: most of the stage, leaving the orb a
 * band above it; all of it once the keyboard has taken the rest. */
export function phoneDrawerHeight(stage: number): number {
  return stage < 520 ? stage - CONSOLE_BOTTOM : Math.round(stage * 0.7);
}

/** The last group of the session code: the whole code has no room here. */
export function sessionTail(sessionId: string): string {
  return formatSession(sessionId).split("·").pop() || "NEW";
}

function useBoxSize(ref: RefObject<HTMLElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setSize((prev) =>
        prev.width === Math.round(r.width) && prev.height === Math.round(r.height)
          ? prev
          : { width: Math.round(r.width), height: Math.round(r.height) },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

export function PhoneCockpit({
  agentName,
  color,
  state,
  audioLevel,
  readouts,
  sessionId = "",
  voiceStatus,
  onOrbTap,
  onExit,
  bar,
  children,
}: {
  agentName: string;
  /** The agent's stored avatar colour; see AzarisSurface. */
  color?: string;
  state: AzarisState;
  audioLevel: number;
  /** The voice link's real facts: path, recogniser, wait, turns, last reply. */
  readouts: Readout[];
  /** The open conversation's key; its last group is the SESSION readout. */
  sessionId?: string;
  /** The voice link's own status, for the badge. */
  voiceStatus?: VoiceStatus;
  /** A tap on the orb: start or stop the voice link. */
  onOrbTap?: () => void;
  /** Leave the cockpit for Chat. Renders EXIT and arms Esc. */
  onExit?: () => void;
  /** The console's always-visible strip: the voice link (VoiceBar compact). */
  bar?: ReactNode;
  /** The drawer above it: the conversation. Mounted closed. */
  children: ReactNode;
}) {
  useEscToExit(onExit);
  const status = voiceStatus ?? ORB_TO_STATUS[state];
  const [open, setOpen] = useState(false);
  const palette = useSpeakPalette(color);
  const stageRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  const stage = useBoxSize(stageRef);
  const strip = useBoxSize(stripRef);

  // Worked out from the stage and the strip, which a toggle leaves alone,
  // rather than measured off the drawer while it slides: the orb takes its
  // new size once and eases into it alongside the drawer.
  const stripH = strip.height || STRIP_GUESS;
  const openHeight = Math.max(stripH + 2, phoneDrawerHeight(stage.height));
  const consoleH = open ? openHeight : stripH + 2;
  const drawerH = open ? openHeight - stripH - 2 : 0;
  const band = stage.height - consoleH - CONSOLE_BOTTOM;
  const layout = stage.width > 0 ? phoneOrbLayout(stage.width, band) : ({ mode: "none", ring: 0 } as const);
  // The rings are drawn at the closed band's size and scaled, so opening the
  // drawer shrinks the orb without restarting its particles.
  const closed = phoneOrbLayout(stage.width, stage.height - stripH - 2 - CONSOLE_BOTTOM);
  const drawn = Math.max(closed.ring, layout.ring, DRAWN_MIN);
  const full = layout.mode === "full";

  const toggle = useCallback(() => {
    // Closed, the drawer is inert: the keyboard leaves the composer.
    const focused = document.activeElement;
    if (open && focused instanceof HTMLElement && drawerRef.current?.contains(focused)) focused.blur();
    setOpen(!open);
  }, [open]);

  return (
    <div
      className="azaris-scope relative flex h-full min-h-0 flex-col overflow-hidden"
      style={{
        ...speakPaletteVars(palette),
        background: "radial-gradient(ellipse at 50% 40%, #051020 0%, #020510 55%, #000 100%)",
        color: HUD_BLUE,
        fontFamily: HUD_MONO,
        paddingTop: "env(safe-area-inset-top)",
      }}
      data-phone-cockpit
    >
      <GridBackdrop />
      <Scanlines />

      <PhoneHeader agentName={agentName} status={status} onExit={onExit} />

      <div ref={stageRef} className="relative min-h-0 flex-1">
        {/* The orb's band: everything above the console. */}
        <div
          className="absolute inset-x-0 top-0 flex items-center justify-center overflow-hidden"
          style={{ height: Math.max(0, band), transition: `height ${EASE}` }}
        >
          <div className="pointer-events-none absolute inset-0 opacity-80">
            <CornerBrackets inset={8} size={22} thickness={1.25} />
          </div>
          <div className="relative flex w-full flex-col items-center gap-2">
            {full && <PhoneReadouts readouts={readouts} sessionId={sessionId} />}
            <div className="relative flex w-full justify-center">
              {layout.ring > 0 && (
                <PhoneRings ring={layout.ring} drawn={drawn} state={state} audioLevel={audioLevel} hue={palette.orb} onTap={onOrbTap} />
              )}
            </div>
            {full && (
              <div className="pointer-events-none">
                <Waveform width={Math.min(stage.width - 40, layout.ring)} height={WAVE_H} state={state} audioLevel={audioLevel} />
              </div>
            )}
          </div>
        </div>

        {/* The console: the drawer and, under it, the voice link strip. */}
        <div
          className="absolute inset-x-2.5 flex flex-col"
          style={{
            bottom: CONSOLE_BOTTOM,
            border: "1px solid rgb(var(--hud-rgb, 76 195 255) / 0.55)",
            background: "rgba(6,15,27,0.82)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            boxShadow: "0 0 22px rgb(var(--hud-rgb, 76 195 255) / 0.22), inset 0 0 40px rgb(var(--hud-rgb, 76 195 255) / 0.04)",
          }}
          data-console-open={open ? "true" : "false"}
        >
          <PanelCorners />
          <div
            ref={drawerRef}
            className="flex min-h-0 flex-col overflow-hidden"
            style={{ height: Math.max(0, drawerH), transition: `height ${EASE}` }}
            inert={!open}
            aria-hidden={!open}
          >
            {children}
          </div>
          <div
            ref={stripRef}
            className="relative"
            style={{ borderTop: `1px solid rgb(var(--hud-rgb, 76 195 255) / ${open ? 0.18 : 0})`, transition: `border-color ${EASE}` }}
          >
            {bar}
            <div className="absolute right-3 top-2.5">
              <ConsoleToggle phone open={open} pinned={open} onToggle={toggle} />
            </div>
          </div>
        </div>
      </div>
      <div aria-hidden className="shrink-0" style={{ height: "env(safe-area-inset-bottom)" }} />
    </div>
  );
}

/** The identity, the way out, the badge and the clock. */
function PhoneHeader({ agentName, status, onExit }: { agentName: string; status: VoiceStatus; onExit?: () => void }) {
  return (
    <header className="relative flex shrink-0 flex-col gap-2.5 px-4 pb-1 pt-1.5">
      <div className="flex items-center gap-2.5">
        <svg width="22" height="22" aria-hidden className="shrink-0">
          <polygon
            points="11,2 19,7 19,15 11,20 3,15 3,7"
            fill="none"
            strokeWidth="1"
            style={{ stroke: HUD_BLUE, filter: `drop-shadow(0 0 3px ${HUD_BLUE})` }}
          />
          <circle cx="11" cy="11" r="2.5" style={{ fill: HUD_BLUE, filter: `drop-shadow(0 0 3px ${HUD_BLUE})` }} />
        </svg>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2" style={{ fontSize: 10, letterSpacing: "0.3em" }}>
            <span className="truncate" style={{ color: HUD_ICE, fontWeight: 600 }}>
              {agentName.toUpperCase()}
            </span>
            <span className="shrink-0" style={{ opacity: 0.4 }}>{"//"}</span>
            <span className="shrink-0" style={{ opacity: 0.7 }}>VOICE LINK</span>
          </div>
          <div className="truncate" style={{ fontSize: 8, letterSpacing: "0.2em", opacity: 0.55 }}>
            SPEAK · THIS CONVERSATION, OUT LOUD
          </div>
        </div>
        {onExit && <PhoneExit onExit={onExit} />}
      </div>
      <div className="flex items-center justify-between gap-2">
        <PhoneBadges
          badges={[
            { label: LINK_BADGE[status], active: status !== "off" },
          ]}
        />
        <PhoneClock />
      </div>
    </header>
  );
}

/** The top bar's badges, a size under the desktop's so the clock keeps its room beside
 * RESPONDING on a 360-wide screen. */
function PhoneBadges({ badges }: { badges: { label: string; active: boolean }[] }) {
  return (
    <div className="flex min-w-0 items-center gap-1.5" style={{ fontSize: 9, letterSpacing: "0.1em" }}>
      {badges.map((b) => (
        <div
          key={b.label}
          className="flex shrink-0 items-center gap-1.5"
          style={{
            padding: "4px 7px",
            border: `1px solid ${b.active ? HUD_BLUE : HUD_DIM}`,
            background: b.active ? "rgb(var(--hud-rgb, 76 195 255) / 0.08)" : "transparent",
            color: b.active ? HUD_BLUE : "rgb(var(--hud-rgb, 76 195 255) / 0.5)",
          }}
        >
          <span
            aria-hidden
            className="size-1.5"
            style={{
              borderRadius: "50%",
              background: b.active ? HUD_BLUE : "rgb(var(--hud-rgb, 76 195 255) / 0.3)",
              boxShadow: b.active ? `0 0 8px ${HUD_BLUE}` : "none",
              animation: b.active ? "azaris-pulse 2s ease-in-out infinite" : "none",
            }}
          />
          {b.label}
        </div>
      ))}
    </div>
  );
}

/** Seconds, not the desktop's hundredths: a phone's clock ticks once a second. */
function PhoneClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return (
    <div
      className="shrink-0"
      style={{
        fontSize: 15,
        fontWeight: 300,
        letterSpacing: "1.5px",
        color: HUD_ICE,
        textShadow: `0 0 10px ${HUD_BLUE}`,
        fontVariantNumeric: "tabular-nums",
      }}
      suppressHydrationWarning
    >
      {formatTime(now).slice(0, 8)}
    </div>
  );
}

/** The desktop's EXIT (amber, the HUD's one attention colour), without the
 * Esc hint a phone has no key for. */
function PhoneExit({ onExit }: { onExit: () => void }) {
  return (
    <button
      type="button"
      onClick={onExit}
      aria-label="Back to Chat"
      className="flex min-h-9 shrink-0 cursor-pointer items-center gap-[7px] px-3 outline-none"
      style={{
        border: "1px solid rgb(var(--hud-alert-rgb, 255 179 71) / 0.7)",
        background: "rgb(var(--hud-alert-rgb, 255 179 71) / 0.07)",
        color: HUD_AMBER,
        boxShadow: "0 0 12px rgb(var(--hud-alert-rgb, 255 179 71) / 0.22)",
        fontFamily: HUD_MONO,
        fontSize: 11,
        fontWeight: 500,
        letterSpacing: "0.22em",
        textTransform: "uppercase",
      }}
    >
      <X size={12} strokeWidth={2.5} aria-hidden />
      <span>Exit</span>
    </button>
  );
}

/** The band over the ring: what the desktop's top bar reports, cut to what
 * fits — the path, recogniser and wait on the left; the turns, last reply
 * and session on the right. */
function PhoneReadouts({ readouts, sessionId }: { readouts: Readout[]; sessionId: string }) {
  const column = (rows: Readout[], align: "left" | "right") => (
    <div className="flex flex-col gap-[3px]" style={{ textAlign: align }}>
      {rows.map((r) => (
        <div key={r.label} className="whitespace-nowrap">
          <span style={{ color: "rgb(var(--hud-rgb, 76 195 255) / 0.55)" }}>{r.label} · </span>
          <span style={{ color: HUD_ICE, opacity: 0.9 }}>{r.value}</span>
        </div>
      ))}
    </div>
  );
  return (
    <div
      className="pointer-events-none flex w-full items-start justify-between gap-3 px-5"
      style={{ fontSize: 8.5, letterSpacing: "0.15em", lineHeight: 1.35 }}
      data-testid="phone-readouts"
    >
      {column(readouts.slice(0, 3), "left")}
      {column([...readouts.slice(3), { label: "SESSION", value: sessionTail(sessionId) }], "right")}
    </div>
  );
}

/** The orb in its rings (the desktop stage's), drawn at `drawn` and scaled
 * to `ring`. A tap starts or stops the voice link; the strip's button is
 * the accessible way to do the same. */
function PhoneRings({
  ring,
  drawn,
  state,
  audioLevel,
  hue,
  onTap,
}: {
  ring: number;
  drawn: number;
  state: AzarisState;
  audioLevel: number;
  hue: OrbPalette;
  onTap?: () => void;
}) {
  return (
    <div
      aria-hidden
      onClick={onTap}
      className="relative shrink-0 cursor-pointer"
      style={{ width: ring, height: ring, transition: `width ${EASE}, height ${EASE}`, WebkitTapHighlightColor: "transparent" }}
      data-testid="phone-orb"
    >
      <div
        className="absolute left-1/2 top-1/2"
        style={{
          width: drawn,
          height: drawn,
          transform: `translate(-50%, -50%) scale(${ring / drawn})`,
          transition: `transform ${EASE}`,
        }}
      >
        <CompassRing size={drawn} radius={drawn * 0.484} speed={120} />
        <RingDial size={drawn * 0.906} radius={drawn * 0.4375} speed={40} dashCount={80} opacity={0.5} segmentPattern="ticks" />
        <RingDial size={drawn * 0.8125} radius={drawn * 0.39} speed={25} opacity={0.55} segmentPattern="chunks" color={HUD_AMBER} reverse />
        <RingDial size={drawn * 0.72} radius={drawn * 0.344} speed={60} opacity={0.35} segmentPattern="ticks" dashCount={120} />
        <div className="absolute inset-0 flex items-center justify-center">
          <AzarisOrb
            state={state}
            size={Math.round(drawn * 0.656)}
            particleCount={1000}
            intensity={70}
            audioLevel={audioLevel}
            hue={hue}
            connectDistance={0.14}
          />
        </div>
      </div>
    </div>
  );
}
