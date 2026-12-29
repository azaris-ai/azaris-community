// Preset avatar tints for the workspace shell, in spectrum order. Class
// strings are literal so Tailwind's scanner picks them up. "blue" is the
// default (the brand accent, matching the /meet intro bots) and is stored
// server-side as "" — an unset color renders the blue bot.
//
// `bot` is the [top, bottom] gradient pair for the bot-face avatar (the
// family's 400 → 600); the letter tile uses the translucent `tile`/`text`
// classes instead. The two neutrals at the end override
// the bot's dark eye ink (`eyes`) and draw a faint outline (`edge`) so a
// black bot is not a hole in the dark shell and a white one is not a hole
// in the light one.
export type AgentColor = {
  tile: string;
  text: string;
  swatch: string;
  bot: readonly [string, string];
  eyes?: string;
  edge?: string;
};

export const AGENT_COLORS = {
  red: {
    tile: "bg-red-500/10 ring-red-500/25",
    text: "text-red-400",
    swatch: "bg-red-400",
    bot: ["#f87171", "#dc2626"],
  },
  orange: {
    tile: "bg-orange-500/10 ring-orange-500/25",
    text: "text-orange-400",
    swatch: "bg-orange-400",
    bot: ["#fb923c", "#ea580c"],
  },
  amber: {
    tile: "bg-amber-500/10 ring-amber-500/25",
    text: "text-amber-400",
    swatch: "bg-amber-400",
    bot: ["#fbbf24", "#d97706"],
  },
  yellow: {
    tile: "bg-yellow-500/10 ring-yellow-500/25",
    text: "text-yellow-400",
    swatch: "bg-yellow-400",
    bot: ["#facc15", "#ca8a04"],
  },
  lime: {
    tile: "bg-lime-500/10 ring-lime-500/25",
    text: "text-lime-400",
    swatch: "bg-lime-400",
    bot: ["#a3e635", "#65a30d"],
  },
  green: {
    tile: "bg-green-500/10 ring-green-500/25",
    text: "text-green-400",
    swatch: "bg-green-400",
    bot: ["#4ade80", "#16a34a"],
  },
  emerald: {
    tile: "bg-emerald-500/10 ring-emerald-500/25",
    text: "text-emerald-400",
    swatch: "bg-emerald-400",
    bot: ["#34d399", "#059669"],
  },
  teal: {
    tile: "bg-teal-500/10 ring-teal-500/25",
    text: "text-teal-400",
    swatch: "bg-teal-400",
    bot: ["#2dd4bf", "#0d9488"],
  },
  cyan: {
    tile: "bg-cyan-500/10 ring-cyan-500/25",
    text: "text-cyan-400",
    swatch: "bg-cyan-400",
    bot: ["#22d3ee", "#0891b2"],
  },
  sky: {
    tile: "bg-sky-500/10 ring-sky-500/25",
    text: "text-sky-400",
    swatch: "bg-sky-400",
    bot: ["#38bdf8", "#0284c7"],
  },
  blue: {
    tile: "bg-primary/10 ring-primary/20",
    text: "text-primary",
    swatch: "bg-primary",
    bot: ["#60a5fa", "#2563eb"],
  },
  indigo: {
    tile: "bg-indigo-500/10 ring-indigo-500/25",
    text: "text-indigo-400",
    swatch: "bg-indigo-400",
    bot: ["#818cf8", "#4f46e5"],
  },
  violet: {
    tile: "bg-violet-500/10 ring-violet-500/25",
    text: "text-violet-400",
    swatch: "bg-violet-400",
    bot: ["#a78bfa", "#7c3aed"],
  },
  purple: {
    tile: "bg-purple-500/10 ring-purple-500/25",
    text: "text-purple-400",
    swatch: "bg-purple-400",
    bot: ["#c084fc", "#9333ea"],
  },
  fuchsia: {
    tile: "bg-fuchsia-500/10 ring-fuchsia-500/25",
    text: "text-fuchsia-400",
    swatch: "bg-fuchsia-400",
    bot: ["#e879f9", "#c026d3"],
  },
  pink: {
    tile: "bg-pink-500/10 ring-pink-500/25",
    text: "text-pink-400",
    swatch: "bg-pink-400",
    bot: ["#f472b6", "#db2777"],
  },
  rose: {
    tile: "bg-rose-500/10 ring-rose-500/25",
    text: "text-rose-400",
    swatch: "bg-rose-400",
    bot: ["#fb7185", "#e11d48"],
  },
  slate: {
    tile: "bg-slate-500/10 ring-slate-500/25",
    text: "text-slate-400",
    swatch: "bg-slate-400",
    bot: ["#94a3b8", "#475569"],
  },
  black: {
    tile: "bg-zinc-950 ring-white/20",
    text: "text-zinc-100",
    swatch: "bg-zinc-950 ring-1 ring-white/30",
    bot: ["#2c2c31", "#09090b"],
    eyes: "rgba(255, 255, 255, 0.92)",
    edge: "rgba(255, 255, 255, 0.18)",
  },
  white: {
    tile: "bg-white ring-black/15",
    text: "text-zinc-900",
    swatch: "bg-white ring-1 ring-black/20",
    bot: ["#ffffff", "#d4d4d8"],
    edge: "rgba(0, 0, 0, 0.14)",
  },
} as const satisfies Record<string, AgentColor>;

export type AgentColorId = keyof typeof AGENT_COLORS;

export const AGENT_COLOR_IDS = Object.keys(AGENT_COLORS) as AgentColorId[];

/** The tinted colors only, for surfaces that hash something (a community
 * handle) into a color: appending black and white to the full list must
 * not reshuffle everyone's existing avatar, and a neutral tile makes a
 * poor identity color anyway. */
export const MEMBER_COLOR_IDS = AGENT_COLOR_IDS.filter(
  (id) => !agentColor(id).edge,
);

/** The palette entry for a stored color id, defaulting to blue. */
export function agentColor(id: string | undefined): AgentColor {
  return AGENT_COLORS[(id ?? "") as AgentColorId] ?? AGENT_COLORS.blue;
}

// The agents.color column is an opaque string to the server, so the face
// style rides in it with no schema change: "<id>" (or "") renders the bot
// face — the default — while "letter:<id>" renders the letter tile. Emoji
// and uploaded images stay separate fields, as before.
export function parseAvatarColor(raw: string | undefined): {
  face: "bot" | "letter";
  color: AgentColorId;
} {
  const value = raw ?? "";
  const letter = value.startsWith("letter:");
  const id = (letter ? value.slice("letter:".length) : value) as AgentColorId;
  return {
    face: letter ? "letter" : "bot",
    color: AGENT_COLORS[id] ? id : "blue",
  };
}

/** A random color for a new agent, preferring one no existing agent uses
 * (pass the stored color values, "letter:…" and "" included). Every color
 * taken → any random one. */
export function randomAgentColor(
  usedColors: Array<string | undefined>,
): AgentColorId {
  const used = new Set(usedColors.map((c) => parseAvatarColor(c).color));
  const fresh = AGENT_COLOR_IDS.filter((id) => !used.has(id));
  const pool = fresh.length > 0 ? fresh : AGENT_COLOR_IDS;
  return pool[Math.floor(Math.random() * pool.length)];
}
