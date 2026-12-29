"use client";

// Sci-fi HUD chrome: corner brackets, radial dials, the status badge, the
// waveform, backdrops and the clock. Composable pieces, and only decoration:
// nothing here makes up a reading.
//
// Under Reduce Motion the chrome holds still: the rings stop turning, the
// badge stops pulsing and the waveform is a fixed shape per state. The clock
// still ticks: a changing number is not motion.

import { Fragment, useEffect, useMemo, useState, type CSSProperties } from "react";

import { usePrefersReducedMotion } from "@/app/_hooks/use-prefers-reduced-motion";
import type { AzarisState } from "./azaris-orb";

// The frame colours read CSS variables that the cockpit's `.azaris-scope`
// root sets from the agent's Speak palette (lib/speak-palette.ts);
// the fallbacks are Speak's own blue. SVG paint goes through `style`, not
// the fill/stroke attributes, so the variables resolve in every browser.
export const HUD_BLUE = "var(--hud, #4cc3ff)";
export const HUD_DIM = "rgb(var(--hud-rgb, 76 195 255) / 0.35)";
// The HUD's one attention colour (EXIT, Stop, ERR, the amber ring): amber,
// unless the agent's own colour is warm enough to swallow it.
export const HUD_AMBER = "var(--hud-alert, #ffb347)";
export const HUD_ICE = "var(--hud-ice, #aee6ff)";

/** The HUD colour at an opacity. */
export function hudA(alpha: number): string {
  return `rgb(var(--hud-rgb, 76 195 255) / ${alpha})`;
}
export const HUD_MONO = "'JetBrains Mono', monospace";

// ─── Corner brackets — classic HUD frame ───
export function CornerBrackets({
  inset = 24,
  color = HUD_BLUE,
  size = 28,
  thickness = 1.5,
}: {
  inset?: number;
  color?: string;
  size?: number;
  thickness?: number;
}) {
  const corner = (pos: string) => {
    const v: Record<string, number | string> = {
      top: pos.includes("t") ? inset : "auto",
      bottom: pos.includes("b") ? inset : "auto",
      left: pos.includes("l") ? inset : "auto",
      right: pos.includes("r") ? inset : "auto",
    };
    const horiz = pos.includes("l") ? "left" : "right";
    const vert = pos.includes("t") ? "top" : "bottom";
    return (
      <div style={{ position: "absolute", ...v, width: size, height: size, pointerEvents: "none" } as CSSProperties}>
        <div style={{ position: "absolute", [horiz]: 0, [vert]: 0, width: size, height: thickness, background: color, boxShadow: `0 0 8px ${color}` } as CSSProperties} />
        <div style={{ position: "absolute", [horiz]: 0, [vert]: 0, width: thickness, height: size, background: color, boxShadow: `0 0 8px ${color}` } as CSSProperties} />
        <div style={{ position: "absolute", [horiz]: size + 4, [vert]: thickness / 2 - 1.5, width: 3, height: 3, background: color, boxShadow: `0 0 6px ${color}` } as CSSProperties} />
      </div>
    );
  };
  return <>{["tl", "tr", "bl", "br"].map((p) => <Fragment key={p}>{corner(p)}</Fragment>)}</>;
}

// ─── Rotating ring dial around the orb ───
export function RingDial({
  size,
  radius,
  thickness = 1,
  speed = 20,
  color = HUD_BLUE,
  dashCount = 60,
  opacity = 0.7,
  reverse = false,
  segmentPattern = "ticks",
}: {
  size: number;
  radius: number;
  thickness?: number;
  speed?: number;
  color?: string;
  dashCount?: number;
  opacity?: number;
  reverse?: boolean;
  segmentPattern?: "ticks" | "chunks" | "arc";
}) {
  const still = usePrefersReducedMotion();
  const circumference = 2 * Math.PI * radius;
  let dasharray: string;
  if (segmentPattern === "ticks") {
    dasharray = `${(circumference / dashCount) * 0.3} ${(circumference / dashCount) * 0.7}`;
  } else if (segmentPattern === "chunks") {
    dasharray = `${circumference * 0.08} ${circumference * 0.02} ${circumference * 0.04} ${circumference * 0.02} ${circumference * 0.15} ${circumference * 0.04} ${circumference * 0.25} ${circumference * 0.02} ${circumference * 0.38}`;
  } else {
    dasharray = `${circumference * 0.6} ${circumference * 0.4}`;
  }
  return (
    <svg width={size} height={size} style={{ position: "absolute", left: `calc(50% - ${size / 2}px)`, top: `calc(50% - ${size / 2}px)`, pointerEvents: "none" }}>
      <g style={{
        transformOrigin: `${size / 2}px ${size / 2}px`,
        animation: still ? "none" : `azaris-rotate ${speed}s linear infinite ${reverse ? "reverse" : ""}`,
      }}>
        <circle cx={size / 2} cy={size / 2} r={radius}
          fill="none" strokeWidth={thickness}
          strokeDasharray={dasharray}
          opacity={opacity}
          style={{ stroke: color, filter: `drop-shadow(0 0 4px ${color})` }} />
      </g>
    </svg>
  );
}

// ─── Labeled compass-style ring with heading numbers ───
export function CompassRing({
  size,
  radius,
  color = HUD_BLUE,
  speed = 60,
}: {
  size: number;
  radius: number;
  color?: string;
  speed?: number;
}) {
  const still = usePrefersReducedMotion();
  const ticks = [];
  for (let i = 0; i < 36; i++) {
    const deg = i * 10;
    const rad = ((deg - 90) * Math.PI) / 180;
    const inner = i % 3 === 0 ? radius - 10 : radius - 5;
    const outer = radius;
    const cx = size / 2, cy = size / 2;
    ticks.push(
      <line key={i}
        x1={cx + Math.cos(rad) * inner}
        y1={cy + Math.sin(rad) * inner}
        x2={cx + Math.cos(rad) * outer}
        y2={cy + Math.sin(rad) * outer}
        strokeWidth={i % 9 === 0 ? 1.5 : 0.75}
        opacity={i % 3 === 0 ? 0.9 : 0.5} style={{ stroke: color }} />,
    );
    if (i % 3 === 0) {
      const tx = cx + Math.cos(rad) * (radius - 22);
      const ty = cy + Math.sin(rad) * (radius - 22);
      ticks.push(
        // The bearing labels orbit with the ring but must stay level: each
        // one counter-spins around its own anchor with the SAME animation
        // played in reverse, so the parent group's rotation cancels out of
        // its orientation while its position keeps orbiting.
        <g key={"t" + i} style={{
          transformOrigin: `${tx}px ${ty}px`,
          animation: still ? "none" : `azaris-rotate ${speed}s linear infinite reverse`,
        }}>
          <text x={tx} y={ty} fontSize="9" fontFamily={HUD_MONO}
            textAnchor="middle" dominantBaseline="middle" opacity={0.7} style={{ fill: color }}>
            {deg.toString().padStart(3, "0")}
          </text>
        </g>,
      );
    }
  }
  return (
    <svg width={size} height={size} style={{ position: "absolute", left: `calc(50% - ${size / 2}px)`, top: `calc(50% - ${size / 2}px)`, pointerEvents: "none" }}>
      <g style={{
        transformOrigin: `${size / 2}px ${size / 2}px`,
        animation: still ? "none" : `azaris-rotate ${speed}s linear infinite`,
        filter: `drop-shadow(0 0 3px ${color})`,
      }}>
        {ticks}
      </g>
    </svg>
  );
}

// ─── HUD button — the bracketed control the stage's console used ───
export function HudButton({
  tone = "blue",
  strong = false,
  className,
  style,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Amber is the attention colour: a link that is live, a way out. */
  tone?: "blue" | "amber";
  /** Filled and glowing (the primary action of its row). */
  strong?: boolean;
}) {
  const [hot, setHot] = useState(false);
  const tint = (alpha: number) => (tone === "amber" ? `rgb(var(--hud-alert-rgb, 255 179 71) / ${alpha})` : hudA(alpha));
  const text = tone === "amber" ? HUD_AMBER : HUD_ICE;
  const lit = strong || hot;
  return (
    <button
      type="button"
      {...rest}
      onPointerEnter={(e) => { setHot(true); rest.onPointerEnter?.(e); }}
      onPointerLeave={(e) => { setHot(false); rest.onPointerLeave?.(e); }}
      onFocus={(e) => { setHot(true); rest.onFocus?.(e); }}
      onBlur={(e) => { setHot(false); rest.onBlur?.(e); }}
      className={"cursor-pointer whitespace-nowrap outline-none disabled:cursor-not-allowed disabled:opacity-40 " + (className ?? "")}
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "5px 12px",
        border: `1px solid ${tint(lit ? 0.95 : 0.6)}`,
        background: tint(lit ? 0.14 : 0.06),
        color: text,
        boxShadow: lit ? `0 0 12px ${tint(0.35)}` : "none",
        fontFamily: HUD_MONO,
        fontSize: 10,
        letterSpacing: "0.22em",
        textTransform: "uppercase",
        transition: "border-color 120ms, background 120ms, box-shadow 120ms",
        ...style,
      }}
    >
      {children}
    </button>
  );
}

// ─── Status badges row ───
export function StatusBadges({
  badges,
  compact = false,
}: {
  badges: { label: string; active: boolean }[];
  compact?: boolean;
}) {
  const still = usePrefersReducedMotion();
  return (
    <div style={{ display: "flex", gap: 10, alignItems: "center", fontFamily: HUD_MONO, fontSize: 10, letterSpacing: "0.1em" }}>
      {badges.map((b, i) => (
        <div key={i} style={{
          display: "flex", alignItems: "center", gap: 6,
          padding: compact ? "3px 8px" : "5px 10px",
          border: `1px solid ${b.active ? HUD_BLUE : HUD_DIM}`,
          background: b.active ? "rgb(var(--hud-rgb, 76 195 255) / 0.08)" : "transparent",
          color: b.active ? HUD_BLUE : "rgb(var(--hud-rgb, 76 195 255) / 0.5)",
          textTransform: "uppercase",
          position: "relative",
        }}>
          <div style={{
            width: 6, height: 6, borderRadius: "50%",
            background: b.active ? HUD_BLUE : "rgb(var(--hud-rgb, 76 195 255) / 0.3)",
            boxShadow: b.active ? `0 0 8px ${HUD_BLUE}` : "none",
            animation: b.active && !still ? "azaris-pulse 2s ease-in-out infinite" : "none",
          }} />
          {b.label}
        </div>
      ))}
    </div>
  );
}

// ─── Waveform visualizer ───
/**
 * The waveform held still (Reduce Motion): one arch per state, low at
 * standby, taller while the agent thinks, tallest while it talks, so the
 * panel still says what the link is doing with nothing moving.
 */
export function stillWaveform(state: AzarisState, count = 40): number[] {
  const peak = state === "talking" ? 0.75 : state === "thinking" ? 0.45 : 0.2;
  return Array.from({ length: count }, (_, i) => peak * (0.35 + 0.65 * Math.sin(((i + 0.5) / count) * Math.PI)));
}

export function Waveform({
  width = 280,
  height = 60,
  state = "idle",
  audioLevel = 0,
}: {
  width?: number;
  height?: number;
  state?: AzarisState;
  audioLevel?: number;
}) {
  const still = usePrefersReducedMotion();
  const [liveBars, setBars] = useState<number[]>(() => Array(40).fill(0.2));
  const heldBars = useMemo(() => stillWaveform(state, liveBars.length), [state, liveBars.length]);
  const bars = still ? heldBars : liveBars;
  useEffect(() => {
    if (still) return;
    let rafId = 0;
    const tick = () => {
      setBars((prev) =>
        prev.map((_, i) => {
          if (state === "talking") {
            const base = 0.3 + audioLevel * 0.5;
            return base + Math.abs(Math.sin(Date.now() / 100 + i * 0.4) * 0.5) * (0.4 + Math.random() * 0.4);
          } else if (state === "thinking") {
            return 0.2 + Math.abs(Math.sin(Date.now() / 200 + i * 0.2)) * 0.3;
          }
          // Standby still breathes — the cockpit is listening, not off.
          return 0.1 + Math.abs(Math.sin(Date.now() / 800 + i * 0.15)) * 0.15;
        }),
      );
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [state, audioLevel, still]);

  const barW = width / bars.length;
  return (
    <svg width={width} height={height} style={{ overflow: "visible" }}>
      {bars.map((v, i) => {
        const h = v * height;
        return (
          <rect key={i}
            x={i * barW + 0.5} y={(height - h) / 2}
            width={barW - 1} height={h}
            opacity={0.4 + v * 0.5}
            style={{ fill: HUD_BLUE, filter: `drop-shadow(0 0 2px ${HUD_BLUE})` }}
          />
        );
      })}
    </svg>
  );
}

// ─── Grid backdrop (subtle) ───
export function GridBackdrop({ opacity = 0.06 }: { opacity?: number }) {
  return (
    <div style={{
      position: "absolute", inset: 0, pointerEvents: "none",
      backgroundImage: `
        linear-gradient(rgb(var(--hud-rgb, 76 195 255) / ${opacity}) 1px, transparent 1px),
        linear-gradient(90deg, rgb(var(--hud-rgb, 76 195 255) / ${opacity}) 1px, transparent 1px)
      `,
      backgroundSize: "48px 48px",
      maskImage: "radial-gradient(ellipse at center, black 20%, transparent 75%)",
      WebkitMaskImage: "radial-gradient(ellipse at center, black 20%, transparent 75%)",
    }} />
  );
}

// ─── Scanlines (very subtle) ───
export function Scanlines({ opacity = 0.04 }: { opacity?: number }) {
  return (
    <div style={{
      position: "absolute", inset: 0, pointerEvents: "none",
      backgroundImage: `repeating-linear-gradient(
        0deg,
        rgb(var(--hud-rgb, 76 195 255) / ${opacity}) 0,
        rgb(var(--hud-rgb, 76 195 255) / ${opacity}) 1px,
        transparent 1px,
        transparent 3px
      )`,
      mixBlendMode: "overlay",
    }} />
  );
}

// ─── Clock ───
export function useLiveClock(): Date {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setT(new Date()), 100);
    return () => clearInterval(id);
  }, []);
  return t;
}

export function formatTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}.${String(Math.floor(d.getMilliseconds() / 10)).padStart(2, "0")}`;
}

export function formatDate(d: Date): string {
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  return `${String(d.getDate()).padStart(2, "0")} ${months[d.getMonth()]} ${d.getFullYear()}`;
}
