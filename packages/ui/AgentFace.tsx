"use client";

import { useEffect, useId, useRef, type CSSProperties } from "react";

// The bot-face avatar (the /meet intro bots, made real): gradient tile, ear
// pods, glowing antenna, and eyes that blink and follow the cursor. SVG so
// one component is crisp from a 28px row up to a boot screen, and so the
// ears/antenna layer behind the tile by document order instead of z-index
// (which broke inside opacity/z-index stacking contexts).
//
// Shared by the Community app and the hosted product. It holds no product
// data: a caller passes either a roster hex (`color`, resolved against
// `agentTints`) or a resolved `tint`. Motion lives in theme.css (.bot-*).
//
// Every mounted face shares one pointermove listener + rAF: each frame aims
// every face's eyes at the cursor from its own position. Until the pointer
// first moves (and always under prefers-reduced-motion, where the tracking
// never registers) the eyes idle-glance around via CSS, desynced per face.

/** The colours one face is drawn in: the tile's top → bottom gradient (the
 * ears, stem and arm take `bottom`), optional eye ink, and an optional
 * outline for neutrals that would vanish against a same-tone background. */
export type AgentFaceTint = {
  top: string;
  bottom: string;
  eyes?: string;
  edge?: string;
};

export type AgentTint = AgentFaceTint & {
  name: string;
  color: string;
};

// `color` is the hex value persisted in the local roster. Keep the original
// six values stable even when their rendered gradients use different stops.
export const agentTints: readonly AgentTint[] = [
  { name: "red", color: "#ef4444", top: "#f87171", bottom: "#dc2626" },
  { name: "orange", color: "#e86521", top: "#fb923c", bottom: "#ea580c" },
  { name: "amber", color: "#f59e0b", top: "#fbbf24", bottom: "#d97706" },
  { name: "yellow", color: "#eab308", top: "#facc15", bottom: "#ca8a04" },
  { name: "lime", color: "#84cc16", top: "#a3e635", bottom: "#65a30d" },
  { name: "green", color: "#22c55e", top: "#4ade80", bottom: "#16a34a" },
  { name: "emerald", color: "#139c79", top: "#34d399", bottom: "#059669" },
  { name: "teal", color: "#14b8a6", top: "#2dd4bf", bottom: "#0d9488" },
  { name: "cyan", color: "#06b6d4", top: "#22d3ee", bottom: "#0891b2" },
  { name: "sky", color: "#0ea5e9", top: "#38bdf8", bottom: "#0284c7" },
  { name: "blue", color: "#3868ee", top: "#60a5fa", bottom: "#2563eb" },
  { name: "indigo", color: "#6366f1", top: "#818cf8", bottom: "#4f46e5" },
  { name: "violet", color: "#8851e8", top: "#a78bfa", bottom: "#7c3aed" },
  { name: "purple", color: "#a855f7", top: "#c084fc", bottom: "#9333ea" },
  { name: "fuchsia", color: "#d946ef", top: "#e879f9", bottom: "#c026d3" },
  { name: "pink", color: "#ec4899", top: "#f472b6", bottom: "#db2777" },
  { name: "rose", color: "#dd427f", top: "#fb7185", bottom: "#e11d48" },
  { name: "slate", color: "#5f728b", top: "#94a3b8", bottom: "#475569" },
  { name: "black", color: "#09090b", top: "#2c2c31", bottom: "#09090b", eyes: "rgb(255 255 255 / 92%)", edge: "rgb(255 255 255 / 18%)" },
  { name: "white", color: "#ffffff", top: "#ffffff", bottom: "#d4d4d8", edge: "rgb(0 0 0 / 14%)" },
];

export const DEFAULT_AGENT_COLOR = "#3868ee";

const colors = new Map(agentTints.map(tint => [tint.color, tint]));

/** The tint for a roster hex (case-insensitive), defaulting to blue. */
export function agentTint(color: string | undefined): AgentTint {
  return colors.get((color ?? "").trim().toLowerCase()) ?? colors.get(DEFAULT_AGENT_COLOR)!;
}

type TrackedFace = { svg: SVGSVGElement; eyes: SVGGElement };

const faces = new Set<TrackedFace>();
let pointerX = 0;
let pointerY = 0;
let frame = 0;
let listening = false;

/** Aim one face's eyes at a screen point. Full deflection ramps in over the
 * first ~140px so a nearby target doesn't pin the eyes to the edge. CSS px
 * on an SVG child act in user units, so the numbers scale with the size. */
function aimFace(face: TrackedFace, targetX: number, targetY: number) {
  const box = face.svg.getBoundingClientRect();
  if (!box.width) return;
  const dx = targetX - (box.left + box.width / 2);
  const dy = targetY - (box.top + box.height / 2);
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return;
  const k = Math.min(1, dist / 140) / dist;
  face.eyes.style.animation = "none"; // retire the idle glance-around
  face.eyes.style.transform = `translate(${(dx * k * 7).toFixed(2)}px, ${(dy * k * 5).toFixed(2)}px)`;
}

function aimAll() {
  frame = 0;
  for (const face of faces) aimFace(face, pointerX, pointerY);
}

// Social gaze (gaze="social"): instead of following the pointer, each face
// re-aims every couple seconds — usually at a sibling face, sometimes a
// glance into space, sometimes back to center. Registry is module-level so
// faces find each other across components.
const socialFaces = new Set<TrackedFace>();

function socialTick(me: TrackedFace) {
  const others = [...socialFaces].filter(f => f !== me && f.svg.isConnected);
  const box = me.svg.getBoundingClientRect();
  const roll = Math.random();
  if (others.length > 0 && roll < 0.6) {
    const other = others[Math.floor(Math.random() * others.length)];
    const b = other.svg.getBoundingClientRect();
    aimFace(me, b.left + b.width / 2, b.top + b.height / 2);
  } else if (roll < 0.85) {
    aimFace(
      me,
      box.left + box.width / 2 + (Math.random() * 2 - 1) * 300,
      box.top + box.height / 2 + (Math.random() * 2 - 1) * 200,
    );
  } else {
    me.eyes.style.animation = "none";
    me.eyes.style.transform = "translate(0px, 0px)";
  }
}

function onPointerMove(e: PointerEvent) {
  pointerX = e.clientX;
  pointerY = e.clientY;
  if (!frame) frame = requestAnimationFrame(aimAll);
}

function register(face: TrackedFace) {
  faces.add(face);
  if (!listening) {
    listening = true;
    window.addEventListener("pointermove", onPointerMove);
  }
}

function unregister(face: TrackedFace) {
  faces.delete(face);
  if (faces.size === 0 && listening) {
    listening = false;
    window.removeEventListener("pointermove", onPointerMove);
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  }
}

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const EYE_INK = "rgba(7, 9, 14, 0.85)";
const LAPTOP_EDGE = "rgba(7, 9, 14, 0.35)";

/** The laptop a working agent sits behind, drawn after the person-at-a-
 * laptop emoji: the back of a tall grey lid, about 1.7 wide to 1 high,
 * running off the bottom edge, with a tiny white Azaris mark where Apple's
 * logo goes. Drawn in the face's own 104×114 units, so it also stands in
 * front of a photo, emoji or letter avatar of the same box. It rises in
 * from below when work starts. */
export function BotLaptop() {
  const lid = `bot-lid-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return (
    <g className="bot-laptop">
      <defs>
        <linearGradient id={lid} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#b4b7bd" />
          <stop offset="1" stopColor="#8e9198" />
        </linearGradient>
      </defs>
      <rect x="9" y="64" width="86" height="66" rx="6" fill={`url(#${lid})`} stroke={LAPTOP_EDGE} strokeWidth="1.5" />
      <rect x="11.5" y="65.4" width="81" height="1.6" rx="0.8" fill="rgba(255, 255, 255, 0.45)" />
      <g className="bot-laptop-light" transform="translate(52 89) scale(0.14) translate(-50 -42)">
        <AzarisMarkPaths />
      </g>
    </g>
  );
}

const HAND_EDGE = "rgba(7, 9, 14, 0.35)";

/** The arm an agent raises when its turn waits on the owner — an approval,
 * a question ("Needs you"): a limb in the ears' darker shade bent at an
 * elbow that stands clear of the head, and a ball hand in the head's
 * gradient, waving from the elbow — twice, then a rest. Dark outlines keep
 * the arm off the head and off a white bot. It may pass the avatar's edge.
 * Same 104×114 units as the face, so it also waves beside a photo, emoji or
 * letter avatar. */
export function BotHand({ arm, hand }: { arm: string; hand: readonly [string, string] }) {
  const fill = `bot-hand-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const limb = (d: string) => (
    <>
      <path d={d} stroke={HAND_EDGE} strokeWidth="11.4" strokeLinecap="round" fill="none" />
      <path d={d} stroke={arm} strokeWidth="9" strokeLinecap="round" fill="none" />
    </>
  );
  return (
    <g className="bot-hand">
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={hand[0]} />
          <stop offset="1" stopColor={hand[1]} />
        </linearGradient>
      </defs>
      {limb("M66 76 L98 58")}
      {/* The wave turns the forearm about the elbow. */}
      <g className="bot-hand-wave">
        {limb("M98 58 L88 21")}
        <circle cx="88" cy="21" r="11.5" fill={`url(#${fill})`} stroke={HAND_EDGE} strokeWidth="1.2" />
      </g>
    </g>
  );
}

/** The Azaris logo traced in one colour for the lid: the A, the network-line
 * Z and its three nodes, in a 100-wide box centred on (50, 42). Simplified —
 * it is drawn about 14 units wide. */
function AzarisMarkPaths() {
  return (
    <>
      <g fill="none" stroke="#ffffff" strokeLinejoin="round">
        <path d="M5.5 81.5 L49.8 4.5 L69 36.5" strokeWidth="10.5" />
        <path d="M77.5 47.5 L87.5 64.5" strokeWidth="10.5" />
        <path d="M15.8 63.5 L93 33" strokeWidth="4.2" />
        <path d="M86 37 L23 79 H93" strokeWidth="5.5" />
      </g>
      <g fill="#ffffff">
        <circle cx="15.8" cy="63.5" r="8.8" />
        <circle cx="93" cy="33" r="7" />
        <circle cx="93" cy="76.5" r="7" />
      </g>
    </>
  );
}

export type AgentFaceProps = {
  /** Roster hex from `agentTints` (case-insensitive); unknown → blue.
   * Ignored when `tint` is given. */
  color?: string;
  /** Resolved colours, for callers with their own palette. Beats `color`. */
  tint?: AgentFaceTint;
  /** Width and height in px. Defaults to 80 unless `className` is given, in
   * which case the class sizes the face (e.g. "h-10 w-10"). */
  size?: number;
  /** Classes on the <svg>. With a className and no `size`, the component
   * sets no inline display/overflow either: the caller owns layout. */
  className?: string;
  /** "pointer": eyes follow the cursor (default). "social": faces glance
   * around and at each other on their own — a landing mock. */
  gaze?: "pointer" | "social";
  /** At its laptop: the head settles smaller behind the lid, and the eyes
   * peek over it and read across, instead of following the cursor. */
  working?: boolean;
  /** Community alias of `working`. */
  speaking?: boolean;
  /** Its turn waits on the owner: the laptop goes, and the bot raises a
   * hand and waves, eyes on the cursor (the owner). Beats `working`. */
  needsYou?: boolean;
};

export function AgentFace({
  color,
  tint,
  size,
  className,
  gaze = "pointer",
  working,
  speaking,
  needsYou = false,
}: AgentFaceProps) {
  const reading = Boolean(working || speaking) && !needsYou;
  const svgRef = useRef<SVGSVGElement>(null);
  const eyesRef = useRef<SVGGElement>(null);
  // Stripped to url(#…)-safe characters (React 19 ids carry guillemets).
  const instanceId = useId().replace(/[^a-zA-Z0-9_-]/g, "");

  useEffect(() => {
    const svg = svgRef.current;
    const eyes = eyesRef.current;
    if (!svg || !eyes) return;
    // Desync the idle loops (post-hydration, so SSR markup stays stable) —
    // a sidebar of bots shouldn't blink in unison.
    eyes.style.animationDelay = `${(-Math.random() * 8.5).toFixed(2)}s`;
    const blinkDelay = `${(-Math.random() * 4.6).toFixed(2)}s`;
    for (const eye of eyes.querySelectorAll<SVGElement>(".bot-eye")) {
      eye.style.animationDelay = blinkDelay;
    }
    if (prefersReducedMotion()) return;
    if (reading) {
      // The peek-and-read loop (theme.css .bot-eyes-working) takes the eyes
      // back from wherever the cursor last aimed them, starting now.
      eyes.style.animation = "";
      eyes.style.transform = "";
      eyes.style.animationDelay = "";
      return;
    }
    const face = { svg, eyes };
    if (gaze === "social") {
      socialFaces.add(face);
      let timer = 0;
      const tick = () => {
        socialTick(face);
        timer = window.setTimeout(tick, 1400 + Math.random() * 2200);
      };
      timer = window.setTimeout(tick, Math.random() * 1500);
      return () => {
        window.clearTimeout(timer);
        socialFaces.delete(face);
      };
    }
    register(face);
    return () => unregister(face);
  }, [gaze, reading]);

  const { top: hi, bottom: lo, eyes: eyeInk = EYE_INK, edge: edgeColor } = tint ?? agentTint(color);
  // Neutrals outline the tile, ears and stem so they keep an edge against
  // a background of the same tone; the stroke scales with the face.
  const edge = edgeColor
    ? { stroke: edgeColor, strokeWidth: 2, paintOrder: "stroke" as const }
    : undefined;
  // Per-INSTANCE gradient id. Shared per-color ids broke: url(#…) resolves
  // to the first matching id in the document, and when that instance sits in
  // a hidden subtree (a hidden mobile shell, a closed dialog) some browsers
  // drop the reference — invisible tiles on random colors.
  const gradient = `bot-fill-${instanceId}`;

  const px = size ?? (className === undefined ? 80 : undefined);
  const style: CSSProperties | undefined = px === undefined
    ? undefined
    : { display: "block", overflow: needsYou ? "visible" : "hidden" };
  const headClass = needsYou ? "bot-head bot-head-waving" : reading ? "bot-head bot-head-working" : "bot-head";

  return (
    <svg
      ref={svgRef}
      viewBox="0 0 104 114"
      width={px}
      height={px}
      className={className}
      style={style}
      aria-hidden
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={hi} />
          <stop offset="1" stopColor={lo} />
        </linearGradient>
      </defs>
      {/* The arm rises from behind the head. */}
      {needsYou && <BotHand arm={lo} hand={[hi, lo]} />}
      <g className={headClass}>
        {/* ears + antenna stem first: document order tucks them behind the tile */}
        <rect x="0" y="53" width="12" height="30" rx="3.5" fill={lo} {...edge} />
        <rect x="92" y="53" width="12" height="30" rx="3.5" fill={lo} {...edge} />
        <rect x="49.75" y="8" width="4.5" height="20" rx="2.25" fill={lo} {...edge} />
        <circle className="bot-halo" cx="52" cy="7" r="9" fill={hi} opacity="0.35" />
        <circle cx="52" cy="7" r="5.5" fill={hi} {...edge} />
        <rect x="6" y="22" width="92" height="92" rx="26" fill={`url(#${gradient})`} {...edge} />
        <g ref={eyesRef} className={reading ? "bot-eyes bot-eyes-working" : "bot-eyes"}>
          <rect className="bot-eye" x="34.5" y="56" width="11" height="24" rx="5.5" fill={eyeInk} />
          <rect className="bot-eye" x="58.5" y="56" width="11" height="24" rx="5.5" fill={eyeInk} />
        </g>
      </g>
      {reading && <BotLaptop />}
    </svg>
  );
}
