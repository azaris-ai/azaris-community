// What an approval shows must be what the call does. Text from an agent can
// hold characters that draw nothing (zero-width, tags) or reorder what is
// drawn (bidirectional controls), so one command reads as another. Here they
// become visible marks: "rm ⟨U+202E⟩gpj.exe".

/** Emoji built with joiners and variation selectors stay as they are. */
const EMOJI = /[#*0-9]️?⃣|\p{Extended_Pictographic}(?:︎|️)?\p{Emoji_Modifier}?(?:‍\p{Extended_Pictographic}(?:︎|️)?\p{Emoji_Modifier}?)*/u;

/**
 * Control, format (Cf: bidirectional, zero-width, tags), line and paragraph
 * separators, and the letters and selectors that draw nothing. Newline and
 * tab are left to the callers.
 */
const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}ᅟᅠ⠀ㅤﾠ￼]|͏|[឴-឵]|[᠋-᠏]|[︀-️]|[\u{E0100}-\u{E01EF}]|(?! )\p{Zs}/u;

const SCAN = new RegExp(`(${EMOJI.source})|(\\r\\n|[\\n\\t])|(${HIDDEN.source})`, "gu");

const mark = (c: string) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`;

export interface VisibleText {
  text: string;
  /** Something invisible or direction-changing was in it (a space of another width is marked, but isn't that). */
  hidden: boolean;
}

/** `s` with every hidden character marked. Newlines and tabs stay. */
export function visibleText(s: string): VisibleText {
  let hidden = false;
  const text = s.replace(SCAN, (all: string, emoji: string | undefined, space: string | undefined) => {
    if (emoji !== undefined) return all;
    if (space !== undefined) return space === "\r\n" ? "\n" : space;
    // macOS itself puts such spaces in names: "Screenshot … at 3.45 PM.png".
    if (!/\p{Zs}/u.test(all)) hidden = true;
    return mark(all);
  });
  return { text, hidden };
}

/** The same for a one-line field: a newline can't start a line of its own. */
export function visibleLine(s: string): VisibleText {
  const v = visibleText(s);
  return { text: v.text.replace(/\n/g, "⏎").replace(/\t/g, " "), hidden: v.hidden };
}
