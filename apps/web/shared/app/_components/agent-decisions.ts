// In-chat decision buttons. The agent requests an approval or offers choices by
// emitting a single line:
//
//   DECISION:{"prompt":"Send this email?","options":[{"label":"Approve","send":"Approved"},{"label":"Cancel","send":"No, cancel it"}]}
//
// Line-anchored like the MEDIA: marker so a DECISION: mid-sentence or inside a
// code block is ignored. The marker is ALWAYS stripped from the prose (so prod,
// where the buttons flag is off, never shows raw JSON — it just falls back to
// the agent's plain-text question); the web renders the buttons only when the
// flag is on. Clicking an option sends its `send` text back as the next turn.

export interface DecisionOption {
  label: string;
  /** Text sent back to the agent when this option is picked. */
  send: string;
}

export interface Decision {
  prompt?: string;
  options: DecisionOption[];
}

export interface ParsedDecisions {
  /** Prose with every DECISION: line removed. */
  text: string;
  decisions: Decision[];
}

// Anchored to a line start; the JSON payload runs to end-of-line.
const DECISION_LINE = /^[ \t]*DECISION:[ \t]*(\{.*\})[ \t]*$/gm;

export function parseDecisions(content: string): ParsedDecisions {
  if (!content.includes("DECISION:")) return { text: content, decisions: [] };
  const decisions: Decision[] = [];
  const text = content.replace(DECISION_LINE, (whole, json: string) => {
    const d = safeDecision(json);
    if (!d) return whole; // malformed → leave the line so it's not silently eaten
    decisions.push(d);
    return "";
  });
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), decisions };
}

function safeDecision(json: string): Decision | null {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawOpts = Array.isArray(obj.options) ? obj.options : [];
  const options: DecisionOption[] = [];
  for (const o of rawOpts) {
    if (!o || typeof o !== "object") continue;
    const oo = o as Record<string, unknown>;
    const label = typeof oo.label === "string" ? oo.label.trim() : "";
    if (!label) continue;
    const send = typeof oo.send === "string" && oo.send.trim() ? oo.send : label;
    options.push({ label: label.slice(0, 80), send: send.slice(0, 500) });
  }
  if (options.length === 0 || options.length > 6) return null; // sanity bound
  const prompt = typeof obj.prompt === "string" ? obj.prompt.slice(0, 300) : undefined;
  return { prompt, options };
}
