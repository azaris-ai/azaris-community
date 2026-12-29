"use client";

import type { CSSProperties } from "react";

import { AGENT_COLORS, parseAvatarColor } from "@/app/_components/shell2/agent-colors";
import type { OrbPalette } from "@/app/app/azaris/azaris-orb";
import { useSpeakAgentColors } from "@/lib/speak-agent-colors";


// Speak's colours. The cockpit is Speak's own blue unless this browser
// turns on "Agent colours" in Settings → Preferences; then each agent's Speak
// takes its avatar colour, so you can tell at a glance who you're talking to.
// Off by default: new agents get a random avatar colour, so tinting by default
// would have recoloured nearly everyone's Speak overnight.
//
// The HUD reads the colour through CSS variables set on the `.azaris-scope`
// root (speakPaletteVars): --hud is the frame colour, --hud-rgb its channels
// for translucent strokes, and --hud-ice the pale tint for readouts. The orb
// draws on canvas, so it takes the palette as hex (`orb`).
export type SpeakPalette = {
  orb: OrbPalette;
  hex: string;
  rgb: string;
  ice: string;
  iceRgb: string;
  /** The attention colour (EXIT, Stop, ERR lines, the amber ring). */
  alert: string;
  alertRgb: string;
  /** EXIT's hovered text. */
  alertHot: string;
};

/** Speak's blue, exactly as it was before agent colours. */
export const SPEAK_BLUE: SpeakPalette = {
  orb: { core: "#aee6ff", mid: "#4cc3ff", deep: "#00a8ff", accent: "#ffffff", amber: "#ffb347" },
  hex: "#4cc3ff",
  rgb: "76 195 255",
  ice: "#aee6ff",
  iceRgb: "174 230 255",
  alert: "#ffb347",
  alertRgb: "255 179 71",
  alertHot: "#ffd59a",
};

// Amber is the HUD's attention colour, and on an amber, orange or yellow
// agent it vanishes into the frame: those three get Speak's blue instead.
const WARM = new Set(["amber", "orange", "yellow"]);
const BLUE_ALERT = { alert: SPEAK_BLUE.hex, alertRgb: SPEAK_BLUE.rgb, alertHot: SPEAK_BLUE.ice };

// The neutrals can't use their avatar pair on Speak's black: a black orb is a
// hole, so black is silver, and white is a cool white.
const NEUTRALS: Record<string, { hex: string; deep: string; ice: string }> = {
  black: { hex: "#cbd5e1", deep: "#64748b", ice: "#f1f5f9" },
  white: { hex: "#f4f4f5", deep: "#a1a1aa", ice: "#ffffff" },
};

function channels(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** Halfway to white: the pale "ice" tint the readouts and orb core use. */
function towardWhite(hex: string, amount = 0.5): string {
  return toHex(channels(hex).map((c) => c + (255 - c) * amount) as [number, number, number]);
}

function build(hex: string, deep: string, ice: string, warm: boolean): SpeakPalette {
  const alert = warm
    ? BLUE_ALERT
    : { alert: SPEAK_BLUE.alert, alertRgb: SPEAK_BLUE.alertRgb, alertHot: SPEAK_BLUE.alertHot };
  return {
    orb: { core: ice, mid: hex, deep, accent: "#ffffff", amber: alert.alert },
    hex,
    rgb: channels(hex).join(" "),
    ice,
    iceRgb: channels(ice).join(" "),
    ...alert,
  };
}

// One palette object per colour, so the orb (whose effect restarts when its
// `hue` changes identity) never restarts on a re-render.
const cache = new Map<string, SpeakPalette>();

/** The Speak palette for a stored `agents.color` value ("", "blue",
 * "letter:teal", …). Blue and unknown values are Speak's own blue. */
export function speakPalette(raw: string | undefined): SpeakPalette {
  const { color } = parseAvatarColor(raw);
  if (color === "blue") return SPEAK_BLUE;
  const hit = cache.get(color);
  if (hit) return hit;
  const neutral = NEUTRALS[color];
  const [top, bottom] = AGENT_COLORS[color].bot;
  const warm = WARM.has(color);
  const palette = neutral
    ? build(neutral.hex, neutral.deep, neutral.ice, false)
    : build(top, bottom, towardWhite(top), warm);
  cache.set(color, palette);
  return palette;
}

/** The CSS variables the HUD and the `.azaris-scope` theme read. */
export function speakPaletteVars(palette: SpeakPalette): CSSProperties {
  return {
    "--hud": palette.hex,
    "--hud-rgb": palette.rgb,
    "--hud-ice": palette.ice,
    "--hud-ice-rgb": palette.iceRgb,
    "--hud-alert": palette.alert,
    "--hud-alert-rgb": palette.alertRgb,
    "--hud-alert-hot": palette.alertHot,
  } as CSSProperties;
}

/** The palette Speak draws this agent in: its avatar colour when this
 * browser has "Agent colours" on, Speak's blue otherwise. */
export function useSpeakPalette(color: string | undefined): SpeakPalette {
  return useSpeakAgentColors() ? speakPalette(color) : SPEAK_BLUE;
}
