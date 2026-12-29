// One-line previews (the agent list, notifications) show the agent's last
// reply as text, not as Markdown source. This turns "### Title - **Bold:**
// text" into "Title Bold: text": headings, emphasis, links, code fences,
// list markers, quotes and tables lose their syntax and keep their words.
// The platform's own markers (MEDIA: lines, DECISION: blocks, attachment
// notes) drop out entirely.

export function markdownToPlain(raw: string): string {
  let s = raw.replace(/\r\n?/g, "\n");
  // Platform markers first, while they are still whole lines.
  s = s.replace(/\[User attached a file saved at [^\]\s]+\]/g, "");
  s = s.replace(/^[ \t]*MEDIA:[ \t]*\S+[ \t]*$/gm, "");
  s = s.replace(/^[ \t]*DECISION:.*$/gm, "");
  s = s.replace(/^[ \t]*HTML_RENDER:.*$/gm, "");
  // Fenced code: keep the code, drop the fences and language tag.
  s = s.replace(/^[ \t]*(```|~~~)[^\n]*$/gm, "");
  // Images become their alt text; links keep their label.
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  s = s.replace(/<https?:\/\/[^>]+>/g, (m) => m.slice(1, -1));
  // Block syntax at line starts: headings, quotes, list markers, tasks, rules.
  s = s.replace(/^[ \t]*#{1,6}[ \t]+/gm, "");
  s = s.replace(/^[ \t]*>[ \t]?/gm, "");
  s = s.replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "");
  s = s.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "");
  // Tables: cells stay, pipes and the header rule go.
  s = s.replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, "");
  s = s.replace(/^[ \t]*\||\|[ \t]*$/gm, "").replace(/[ \t]*\|[ \t]*/g, " ");
  // Inline: bold, italic, strikethrough, code. Emphasis markers must hug
  // the text (so "2 * 3" and "a_b" survive).
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2");
  s = s.replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?![\w*])/g, "$1$2");
  s = s.replace(/(^|[^\w_])_(?=\S)([^_\n]*?\S)_(?![\w_])/g, "$1$2");
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1");
  s = s.replace(/`([^`\n]+)`/g, "$1");
  // Escapes and leftover HTML.
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");
  s = s.replace(/<\/?[a-z][^>]*>/gi, "");
  return s.replace(/\s+/g, " ").trim();
}
