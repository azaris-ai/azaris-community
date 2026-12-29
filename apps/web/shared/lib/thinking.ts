// Reasoning summaries arrive as parts — a bold headline, then its body —
// and the parts are concatenated without a separator, so the text reads
// "**Inspecting the link**I've confirmed…". thoughtMarkdown gives each
// headline its own paragraph so it renders as a title over the body.
// Inline bold inside a sentence ("charges **$5,000** today") is left
// alone: only a bold run glued directly to a letter, or one that starts
// right after a sentence end, is a headline.

export function thoughtMarkdown(text: string): string {
  return text
    .replace(/([.!?:])(\*\*[^*\n]{3,120}\*\*)/g, "$1\n\n$2")
    .replace(/(\*\*[^*\n]{3,120}\*\*)(?=[A-Za-z"'(])/g, "$1\n\n");
}

export interface ThoughtParts {
  /** The headline the model wrote, or the whole text when it wrote none. */
  title: string;
  /** What follows the headline; empty when the text has no more to fold. */
  body: string;
}

/**
 * A thought's own words are its title ("Thought process"
 * over "Adding eight items" said nothing). The first bold headline is the
 * title and the rest is the body; an untitled thought puts its text on the
 * title row and has nothing to fold.
 */
export function splitThought(text: string): ThoughtParts {
  const normalized = thoughtMarkdown(text).trim();
  const m = /^\*\*([^*\n]{1,160})\*\*[ \t]*\n?/.exec(normalized);
  if (m) return { title: m[1].trim(), body: normalized.slice(m[0].length).trim() };
  return { title: plainLine(normalized), body: "" };
}

/** Markdown marks off a line that renders as plain text (a title row). */
function plainLine(text: string): string {
  return text.replace(/\*\*|__|`/g, "").replace(/\s*\n+\s*/g, " ").trim();
}
