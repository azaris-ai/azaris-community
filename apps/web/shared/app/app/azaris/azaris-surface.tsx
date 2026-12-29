"use client";

// The cockpit: Speak's HUD wrapped around the REAL conversation. The rings,
// the brackets and the waveform are chrome, and carry no words or numbers
// that claim to measure something: every reading on the stage is a fact about
// this call. The console at the foot of the stage holds
// the same topic bar, transcript, cards and composer Chat renders, reskinned
// through .azaris-scope. The layout: a top bar the full width of the screen, rails down both
// sides with the call's readings and its sound, the orb and its rings as
// the centrepiece, and a framed console under it that holds the whole
// conversation. It reflows instead of
// scaling a fixed stage: the orb takes whatever height the window can spare
// above a console that never shrinks below a readable transcript, and the
// rails drop away when the window cannot spare the width. It fills the whole
// screen — the shell hides its chrome for it — so the HUD carries its own
// way out: EXIT in the top corner, or Esc.

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";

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
  StatusBadges,
  Waveform,
  formatDate,
  formatTime,
  useLiveClock,
} from "./azaris-hud";
import { AzarisOrb, type AzarisState } from "./azaris-orb";
import type { VoiceStatus } from "./voice-status";

const RAIL_LABEL: CSSProperties = {
  fontSize: 9,
  letterSpacing: "0.25em",
  opacity: 0.5,
  marginBottom: 10,
};

// The stage's rails: 250 of content at a 56px inset from the screen edge,
// hung from the top bar beside the rings.
const RAIL_W = 250;
const RAIL_INSET = 56;
// Air between the top bar and the first rail label.
const RAIL_TOP = 24;

// The top bar's badge: the voice link's status in the console's words.
export const LINK_BADGE: Record<VoiceStatus, string> = {
  off: "STANDBY",
  connecting: "CONNECTING",
  listening: "LISTENING",
  thinking: "PROCESSING",
  speaking: "RESPONDING",
};
export const ORB_TO_STATUS: Record<AzarisState, VoiceStatus> = {
  idle: "off",
  thinking: "thinking",
  talking: "speaking",
};

/** One reading in the cockpit: a real fact about this call. */
export interface Readout {
  label: string;
  value: string;
}

// The console is a drawer at the foot of the stage (closed by
// default, so it doesn't take the room). Closed, it is one strip — the
// voice link row — and the orb takes the height above it, up to the stage's
// own size. Open, on hover or pinned with its toggle, it slides up over the
// foot of the rings to about half the window with the topics, the transcript
// and the composer, while the strip stays put under the pointer.
const STAGE_TOP = 130;
const STRIP_H = 46;
const STAGE_GAPS = 36;
const RING_MAX = 640;
const RING_MIN = 240;
const RING_HIDE_BELOW = 560;
const DRAWER_SHARE = 0.52;
const DRAWER_MIN = 320;
const DRAWER_MAX = 600;

function useStageMetrics(): { ring: number; openHeight: number } {
  const [metrics, setMetrics] = useState({ ring: RING_MAX, openHeight: 517 });
  useEffect(() => {
    const measure = () => {
      const h = window.innerHeight;
      const ring =
        h < RING_HIDE_BELOW
          ? 0
          : Math.min(RING_MAX, Math.max(RING_MIN, h - STAGE_TOP - STRIP_H - STAGE_GAPS));
      const openHeight = Math.max(
        STRIP_H,
        Math.min(DRAWER_MAX, Math.max(DRAWER_MIN, Math.round(h * DRAWER_SHARE)), h - STAGE_TOP - 24),
      );
      setMetrics({ ring, openHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return metrics;
}

/** "abc…" → "7E4A·99F2·01CD": the session key in the HUD's readout style. */
export function formatSession(sessionId: string): string {
  const clean = sessionId.replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (!clean) return "NEW";
  const tail = clean.slice(-12).padStart(12, "0");
  return `${tail.slice(0, 4)}·${tail.slice(4, 8)}·${tail.slice(8, 12)}`;
}

/** Esc leaves the cockpit too, but only when nothing else is listening for
 * it: not from inside a text field (the composer closes its command menu on
 * Esc), and not while a menu or dialog is up (they unwind on Esc themselves). */
export function useEscToExit(onExit: (() => void) | undefined) {
  useEffect(() => {
    if (!onExit) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const target = e.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest("input, textarea, select"))
      ) {
        return;
      }
      if (document.querySelector('[role="menu"], [role="dialog"], [role="listbox"]')) return;
      onExit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onExit]);
}

export function AzarisSurface({
  agentName,
  color,
  state,
  audioLevel,
  readouts,
  sessionId = "",
  voiceStatus,
  onExit,
  bar,
  children,
}: {
  agentName: string;
  /** The agent's stored avatar colour (agents.color): Speak's palette when
   * this browser has "Agent colours" on (lib/speak-palette.ts). */
  color?: string;
  state: AzarisState;
  audioLevel: number;
  /** The call's facts: the left rail's, or the top bar's without one. */
  readouts: Readout[];
  /** The voice link's own status, for the top bar's badge: the orb
   * state cannot tell listening from standby. */
  voiceStatus?: VoiceStatus;
  /** The open conversation's key, shown as the SESSION readout. */
  sessionId?: string;
  /** Leave the cockpit for Chat. Renders the EXIT control and arms Esc. */
  onExit?: () => void;
  /** The console's always-visible strip: the voice link row. */
  bar?: ReactNode;
  /** The drawer above it: topics, transcript, composer. Mounted closed. */
  children: ReactNode;
}) {
  const clock = useLiveClock();
  useEscToExit(onExit);
  const status = voiceStatus ?? ORB_TO_STATUS[state];
  const { ring, openHeight } = useStageMetrics();
  // Open while the pointer is over the console, or pinned by its toggle.
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const open = pinned || hovered;
  const leaveTimer = useRef<number | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const onConsoleEnter = (e: ReactPointerEvent) => {
    if (e.pointerType === "touch") return;
    if (leaveTimer.current !== null) {
      window.clearTimeout(leaveTimer.current);
      leaveTimer.current = null;
    }
    setHovered(true);
  };
  const onConsoleLeave = (e: ReactPointerEvent) => {
    if (e.pointerType === "touch") return;
    // A menu raised from the drawer (a topic's context menu) is portalled
    // outside it; the pointer heading there must not shut the drawer.
    if (document.querySelector('[role="menu"], [role="dialog"], [role="listbox"]')) return;
    leaveTimer.current = window.setTimeout(() => setHovered(false), 180);
  };
  useEffect(
    () => () => {
      if (leaveTimer.current !== null) window.clearTimeout(leaveTimer.current);
    },
    [],
  );
  const drawerHeight = open ? Math.max(0, openHeight - (stripRef.current?.offsetHeight ?? STRIP_H)) : 0;
  const readoutRows = useMemo(() => {
    const rows: Readout[][] = [];
    for (let i = 0; i < readouts.length; i += 2) rows.push(readouts.slice(i, i + 2));
    return rows;
  }, [readouts]);
  const palette = useSpeakPalette(color);

  return (
    <div
      className="azaris-scope relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] overflow-hidden xl:grid-cols-[306px_minmax(0,1fr)_306px]"
      style={{
        ...speakPaletteVars(palette),
        gridTemplateRows: "auto minmax(0, 1fr)",
        background: "radial-gradient(ellipse at 50% 40%, #051020 0%, #020510 55%, #000 100%)",
        color: HUD_BLUE,
        fontFamily: HUD_MONO,
      }}
    >
      <GridBackdrop />
      <Scanlines />
      <CornerBrackets inset={18} size={36} />

      {/* ─────────── TOP BAR — the full width, like the stage ─────────── */}
      <header className="col-span-full flex items-start justify-between gap-6 px-14 pt-7">
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2.5" style={{ fontSize: 10, letterSpacing: "0.3em" }}>
            <svg width="22" height="22" aria-hidden>
              <polygon
                points="11,2 19,7 19,15 11,20 3,15 3,7"
                fill="none"
                strokeWidth="1"
                style={{ stroke: HUD_BLUE, filter: `drop-shadow(0 0 3px ${HUD_BLUE})` }}
              />
              <circle cx="11" cy="11" r="2.5" style={{ fill: HUD_BLUE, filter: `drop-shadow(0 0 3px ${HUD_BLUE})` }} />
            </svg>
            <span style={{ color: HUD_ICE, fontWeight: 600 }}>{agentName.toUpperCase()}</span>
            <span style={{ opacity: 0.4 }}>{"//"}</span>
            <span style={{ opacity: 0.7 }}>VOICE LINK</span>
          </div>
          <div style={{ fontSize: 9, opacity: 0.55, letterSpacing: "0.2em" }}>
            SPEAK · THIS CONVERSATION, OUT LOUD
          </div>
          <div className="mt-1">
            <StatusBadges
              badges={[
                { label: LINK_BADGE[status], active: status !== "off" },
              ]}
            />
          </div>
        </div>

        {/* One block on one right edge: the clock and
            EXIT share the first line, and the date and session lines hang
            under EXIT, instead of EXIT standing beside a tall column and
            leaving a hole under itself that pushed the clock inwards. */}
        <div className="flex flex-col items-end" style={{ fontSize: 10, letterSpacing: "0.15em" }}>
          <div className="flex items-center gap-4">
            <div
              style={{
                fontSize: 22,
                lineHeight: "32px",
                color: HUD_ICE,
                fontWeight: 300,
                letterSpacing: "0.1em",
                textShadow: `0 0 10px ${HUD_BLUE}`,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {formatTime(clock)}
            </div>
            {onExit && <ExitControl onExit={onExit} />}
          </div>
          <div className="mt-2" style={{ opacity: 0.7 }}>{formatDate(clock)}</div>
          {/* The stage's session lines. These are the real facts about the
              voice link — path, recogniser, wait, turns, last reply — the
              first place to look when a reply feels slow or the wrong
              model answered. The left rail has them where there is one. */}
          <div className="mt-1.5 flex flex-col items-end gap-0.5 xl:hidden" style={{ fontSize: 9.5 }}>
            <div style={{ opacity: 0.55 }}>SESSION · {formatSession(sessionId)}</div>
            {readoutRows.map((row, i) => (
              <div key={i}>
                {row.map((r, j) => (
                  <span key={r.label}>
                    {j > 0 && <span style={{ opacity: 0.55 }}> · </span>}
                    <span style={{ opacity: 0.55 }}>{r.label} · </span>
                    <span style={{ color: HUD_ICE, opacity: 0.9 }}>{r.value}</span>
                  </span>
                ))}
              </div>
            ))}
          </div>
        </div>
      </header>

      {/* ─────────── LEFT RAIL — what the call is and how it is going ─────────── */}
      <aside className="hidden min-h-0 xl:block" style={{ paddingLeft: RAIL_INSET, paddingTop: RAIL_TOP }}>
        <div style={RAIL_LABEL}>┤ STATUS</div>
        <dl style={{ width: RAIL_W - 30 }}>
          {[{ label: "SESSION", value: formatSession(sessionId) }, ...readouts].map((r) => (
            <div
              key={r.label}
              className="flex items-baseline justify-between gap-4"
              style={{ padding: "9px 0", borderBottom: "1px solid rgb(var(--hud-rgb, 76 195 255) / 0.15)", fontSize: 10, letterSpacing: "0.12em" }}
            >
              <dt style={{ opacity: 0.6 }}>{r.label}</dt>
              <dd style={{ color: HUD_ICE, fontVariantNumeric: "tabular-nums" }}>{r.value}</dd>
            </div>
          ))}
        </dl>
      </aside>

      {/* ─────────── CENTRE — the orb, and the console drawer at its foot ─────────── */}
      <div className="relative flex min-h-0 min-w-0 flex-col items-center px-4 pb-6">
        {ring > 0 && (
          <div
            className="relative flex shrink-0 items-center justify-center"
            style={{ width: ring, height: ring, marginTop: -8 }}
          >
            <CompassRing size={ring} radius={ring * 0.484} speed={120} />
            <RingDial size={ring * 0.906} radius={ring * 0.4375} speed={40} dashCount={80} opacity={0.5} segmentPattern="ticks" />
            <RingDial size={ring * 0.8125} radius={ring * 0.39} speed={25} opacity={0.55} segmentPattern="chunks" color={HUD_AMBER} reverse />
            <RingDial size={ring * 0.72} radius={ring * 0.344} speed={60} opacity={0.35} segmentPattern="ticks" dashCount={120} />
            <div className="absolute inset-0 flex items-center justify-center">
              <AzarisOrb
                state={state}
                size={Math.round(ring * 0.656)}
                particleCount={1400}
                intensity={70}
                audioLevel={audioLevel}
                hue={palette.orb}
                connectDistance={0.14}
              />
            </div>
          </div>
        )}

        {/* The console: the old voice console's frame — full hairline, glow,
            corner marks — as a drawer. The strip at its foot is the voice
            link; the conversation lives above it, mounted but closed, and
            slides up over the rings on hover or when pinned. */}
        <div
          className="absolute inset-x-4 bottom-6 mx-auto flex max-w-[920px] flex-col"
          style={{
            border: "1px solid rgb(var(--hud-rgb, 76 195 255) / 0.55)",
            background: "rgba(6,15,27,0.82)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            boxShadow: "0 0 22px rgb(var(--hud-rgb, 76 195 255) / 0.22), inset 0 0 40px rgb(var(--hud-rgb, 76 195 255) / 0.04)",
          }}
          onPointerEnter={onConsoleEnter}
          onPointerLeave={onConsoleLeave}
          data-console-open={open ? "true" : "false"}
        >
          <PanelCorners />
          <div
            className="flex min-h-0 flex-col overflow-hidden"
            style={{ height: drawerHeight, transition: "height 220ms ease" }}
            inert={!open}
            aria-hidden={!open}
          >
            {children}
          </div>
          <div
            ref={stripRef}
            className="flex items-center"
            style={{ borderTop: `1px solid rgb(var(--hud-rgb, 76 195 255) / ${open ? 0.18 : 0})`, transition: "border-color 220ms ease" }}
          >
            <div className="min-w-0 flex-1">{bar}</div>
            <ConsoleToggle
              open={open}
              pinned={pinned}
              onToggle={() => {
                if (pinned) setHovered(false);
                setPinned((p) => !p);
              }}
            />
          </div>
        </div>
      </div>

      {/* ─────────── RIGHT RAIL — the reply's waveform ─────────── */}
      <aside className="hidden min-h-0 flex-col items-end xl:flex" style={{ paddingRight: RAIL_INSET, paddingTop: RAIL_TOP }}>
        <div style={RAIL_LABEL}>AUDIO ├</div>
        <div style={{ padding: "10px 12px", border: `1px solid ${HUD_DIM}`, background: "rgb(var(--hud-rgb, 76 195 255) / 0.03)" }}>
          <Waveform width={RAIL_W - 26} height={52} state={state} audioLevel={audioLevel} />
        </div>
      </aside>
    </div>
  );
}

/** The way back to Chat. Amber, because amber is the HUD's one attention
 * colour and nothing else in the top bar wears it; the key hint says Esc
 * does the same. */
function ExitControl({ onExit }: { onExit: () => void }) {
  const [hot, setHot] = useState(false);
  return (
    <button
      type="button"
      onClick={onExit}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      aria-label="Back to Chat"
      title="Back to Chat (Esc)"
      className="cursor-pointer outline-none"
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: "8px 12px 8px 14px",
        border: `1px solid ${hot ? HUD_AMBER : "rgb(var(--hud-alert-rgb, 255 179 71) / 0.7)"}`,
        background: hot ? "rgb(var(--hud-alert-rgb, 255 179 71) / 0.16)" : "rgb(var(--hud-alert-rgb, 255 179 71) / 0.07)",
        color: hot ? "var(--hud-alert-hot, #ffd59a)" : HUD_AMBER,
        boxShadow: hot ? "0 0 18px rgb(var(--hud-alert-rgb, 255 179 71) / 0.45)" : "0 0 12px rgb(var(--hud-alert-rgb, 255 179 71) / 0.22)",
        fontFamily: HUD_MONO,
        fontSize: 11,
        fontWeight: 500,
        letterSpacing: "0.22em",
        textTransform: "uppercase",
        transition: "border-color 120ms, background 120ms, color 120ms, box-shadow 120ms",
      }}
    >
      <X size={13} strokeWidth={2} aria-hidden />
      <span>Exit</span>
      <span
        aria-hidden
        style={{
          marginLeft: 2,
          padding: "1px 5px",
          border: "1px solid rgb(var(--hud-alert-rgb, 255 179 71) / 0.45)",
          fontSize: 8,
          letterSpacing: "0.15em",
          opacity: 0.85,
        }}
      >
        ESC
      </span>
    </button>
  );
}

/** Pins the drawer open, or lets it close: the way in for a keyboard or a
 * touch screen, and the way to keep the transcript up while the pointer
 * goes elsewhere. On the phone it is the only way in, at a size a thumb can
 * find, placed by the strip it sits in. */
export function ConsoleToggle({
  open,
  pinned,
  onToggle,
  phone = false,
}: {
  open: boolean;
  pinned: boolean;
  onToggle: () => void;
  phone?: boolean;
}) {
  const [hot, setHot] = useState(false);
  const label = pinned ? "Hide the conversation" : "Show the conversation";
  return (
    <button
      type="button"
      onClick={onToggle}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      aria-expanded={open}
      aria-label={label}
      title={pinned ? "Hide the conversation" : "Keep the conversation open"}
      className={
        (phone ? "size-9" : "mr-3.5 size-7") + " flex shrink-0 cursor-pointer items-center justify-center outline-none"
      }
      style={{
        border: `1px solid rgb(var(--hud-rgb, 76 195 255) / ${pinned || hot ? 0.95 : 0.6})`,
        background: `rgb(var(--hud-rgb, 76 195 255) / ${pinned ? 0.16 : hot ? 0.1 : 0.06})`,
        color: HUD_ICE,
        boxShadow: pinned || hot ? "0 0 12px rgb(var(--hud-rgb, 76 195 255) / 0.35)" : "none",
        transition: "border-color 120ms, background 120ms, box-shadow 120ms",
      }}
    >
      {pinned ? <ChevronDown size={14} strokeWidth={2} aria-hidden /> : <ChevronUp size={14} strokeWidth={2} aria-hidden />}
    </button>
  );
}

/** The console's four corner marks, in the HUD's own bracket language. */
export function PanelCorners() {
  const arm = 12;
  const corner = (x: "left" | "right", y: "top" | "bottom") => (
    <svg
      key={`${x}${y}`}
      width={arm + 1}
      height={arm + 1}
      aria-hidden
      style={{ position: "absolute", [x]: -1, [y]: -1, pointerEvents: "none", filter: `drop-shadow(0 0 3px ${HUD_BLUE})` }}
    >
      <path
        d={
          `M ${x === "left" ? 0 : arm} ${y === "top" ? arm : 0} ` +
          `L ${x === "left" ? 0 : arm} ${y === "top" ? 0 : arm} ` +
          `L ${x === "left" ? arm : 0} ${y === "top" ? 0 : arm}`
        }
        strokeWidth="1.5"
        fill="none" style={{ stroke: HUD_BLUE }} />
    </svg>
  );
  return (
    <>
      {corner("left", "top")}
      {corner("right", "top")}
      {corner("left", "bottom")}
      {corner("right", "bottom")}
    </>
  );
}
