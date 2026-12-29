// /goal: while a conversation has a goal, every agent reply ends with a
// marker line that says whether to start the next turn: GOAL: continue, GOAL: done,
// or GOAL: blocked: <what the agent needs>. It is machinery, not prose, so
// the chat drops it as it renders.

const MARKER_LINE =
  /^[*_`\s>]*goal\s*:\s*(continue|done|blocked)\b[*_`]*\s*(?:[-–—:]\s*)?(.*?)[*_`\s.]*$/i;

/** Most automatic turns an owner can ask for. */
export const GOAL_MAX_TURNS = 100;

/**
 * /goal's arguments: an optional "<N> turns" up front sets the goal's cap
 * on automatic turns ("/goal 40 turns: edit all the clips"). A bare leading
 * number is part of the goal ("/goal 5 thumbnails for the launch").
 * turns is 0 for the default; anything over the ceiling is held to it.
 */
export function parseGoalArgs(args: string): { text: string; turns: number } {
  const m = /^(\d{1,4})\s+turns?\b\s*[:,-]?\s*([\s\S]*)$/i.exec(args.trim());
  if (!m) return { text: args.trim(), turns: 0 };
  return { text: m[2].trim(), turns: Math.min(Math.max(Number(m[1]), 1), GOAL_MAX_TURNS) };
}

export type GoalMarker = "continue" | "done" | "blocked";

// A file hand-over line (MEDIA:<path>) also belongs at a reply's end, so
// a marker before or after it both count.
const MEDIA_LINE = /^\s*MEDIA:\S/;

/** Index of the last line that is neither blank nor a MEDIA: line, or -1. */
function markerAt(lines: string[]): number {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line && !MEDIA_LINE.test(line)) return i;
  }
  return -1;
}

/** The marker on a reply's last non-blank line, or null. */
export function parseGoalMarker(text: string): { marker: GoalMarker; detail: string } | null {
  const lines = text.split("\n");
  const i = markerAt(lines);
  const m = i < 0 ? null : MARKER_LINE.exec(lines[i].trim());
  if (!m) return null;
  return { marker: m[1].toLowerCase() as GoalMarker, detail: m[2].trim() };
}

/** The reply without its marker line; unchanged when it has none. */
export function stripGoalMarker(text: string): string {
  if (!/goal/i.test(text)) return text;
  const lines = text.split("\n");
  const i = markerAt(lines);
  if (i < 0 || !MARKER_LINE.test(lines[i].trim())) return text;
  return [...lines.slice(0, i), ...lines.slice(i + 1)].join("\n").replace(/[ \t\r\n]+$/, "");
}
