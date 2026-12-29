// Agents regularly write tables as bare `a | b` rows with no `| --- |`
// delimiter line. GFM only recognises a table when that line is present, so
// the rows rendered as a wall of pipe-separated text. This repairs that one
// shape before the markdown parser sees it.

const FENCE = /^\s*(```|~~~)/;
const DELIMITER_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const NOT_A_ROW = /^\s*([-*+]\s|\d+[.)]\s|>|#)/;

/** Minimum header + body lines before bare pipe rows count as a table. */
const MIN_ROWS = 3;

/** Cell count of a pipe row, or 0 when the line isn't one. */
function cellCount(line: string): number {
  if (NOT_A_ROW.test(line)) return 0;
  const bare = line
    .replace(/`[^`]*`/g, "") // pipes inside inline code aren't separators
    .replace(/\\\|/g, "")
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "");
  if (!bare.includes("|")) return 0;
  const cells = bare.split("|");
  return cells.every((c) => c.trim() !== "") ? cells.length : 0;
}

/** The header of a table that already has its delimiter. Its cells may be
 * empty (a comparison table's top-left corner usually is). */
function startsTable(line: string, next: string | undefined): boolean {
  return line.includes("|") && next !== undefined && next.includes("|") && DELIMITER_ROW.test(next);
}

export function repairPipeTables(markdown: string): string {
  if (!markdown.includes("|")) return markdown;
  const lines = markdown.split("\n");
  const out: string[] = [];
  let inFence = false;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (FENCE.test(line)) inFence = !inFence;
    if (!inFence && startsTable(line, lines[i + 1])) {
      // Already a table: keep it whole, down to the blank line that ends it.
      while (i < lines.length && lines[i].trim() !== "" && !FENCE.test(lines[i])) out.push(lines[i++]);
      continue;
    }
    const n = inFence ? 0 : cellCount(line);
    if (n < 2) {
      out.push(line);
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && cellCount(lines[end]) === n && !startsTable(lines[end], lines[end + 1])) end++;
    const run = lines.slice(i, end);
    if (run.length >= MIN_ROWS && !DELIMITER_ROW.test(run[0])) {
      if (out.length > 0 && out[out.length - 1].trim() !== "") out.push("");
      out.push(run[0], `|${" --- |".repeat(n)}`, ...run.slice(1));
    } else {
      out.push(...run);
    }
    i = end;
  }
  return out.join("\n");
}
