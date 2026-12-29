// Bare links in plain text: a community post, or a message the owner typed
// in chat. `https://…` counts anywhere, a bare `www.…` only at a word
// start, and sentence punctuation at the end stays prose.

/** A link candidate: a `\S+` run that starts like a URL. */
export const LINK_PATTERN = String.raw`https?:\/\/\S+|www\.\S+`;

/** Punctuation that is prose, not URL, when it ends a `\S+` run. */
const TRAILING_PUNCTUATION = new Set([".", ",", ";", ":", "!", "?", ")", "]", "}", "'", '"']);

export type LinkToken = { kind: "text"; text: string } | { kind: "url"; href: string; text: string };

/**
 * What a LINK_PATTERN match `raw` at `index` in `text` really is: the link
 * with any trailing prose punctuation cut off, or null when it's prose.
 */
export function matchedLink(text: string, index: number, raw: string): { href: string; text: string } | null {
  const link = trimLink(raw);
  // "awww.so" must not become a link: a bare www. only counts at a word
  // start. A trimmed "www." with nothing after the dot is prose too.
  const bareWww = !/^https?:\/\//.test(link);
  const wordStart = index === 0 || /[\s(]/.test(text[index - 1]);
  if (bareWww && (!wordStart || !/^www\.[^\s.]/.test(link))) return null;
  return { href: bareWww ? `https://${link}` : link, text: link };
}

/** Plain text split into prose and links; line breaks stay in the prose. */
export function linkTokens(text: string): LinkToken[] {
  const out: LinkToken[] = [];
  const re = new RegExp(LINK_PATTERN, "g");
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const link = matchedLink(text, m.index, m[0]);
    if (!link) continue;
    if (m.index > pos) out.push({ kind: "text", text: text.slice(pos, m.index) });
    out.push({ kind: "url", ...link });
    // Whatever was trimmed is rescanned as text (it can't start another link).
    pos = m.index + link.text.length;
    re.lastIndex = pos;
  }
  if (pos < text.length) out.push({ kind: "text", text: text.slice(pos) });
  return out;
}

/**
 * Strip sentence punctuation off the end of a `\S+` run. A closing paren is
 * kept only while the link itself opened it (Wikipedia's `Foo_(bar)`), so a
 * link wrapped in prose parentheses loses the wrapper.
 */
function trimLink(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const ch = raw[end - 1];
    if (!TRAILING_PUNCTUATION.has(ch)) break;
    if (ch === ")") {
      const head = raw.slice(0, end);
      if (count(head, "(") >= count(head, ")")) break;
    }
    end -= 1;
  }
  return raw.slice(0, end);
}

function count(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n += 1;
  return n;
}
