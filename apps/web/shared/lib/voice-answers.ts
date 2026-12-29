// Matching a spoken reply to a card the agent is waiting on. Approvals are
// the safety-critical case: the agent has paused before doing something
// consequential, so anything short of a clear yes must NOT approve it. Every
// rule here fails closed — ambiguity returns null and leaves the card open.

import { DEFAULT_SPEAK_LANGUAGE, speakLanguage } from "./speak-languages";

export type ApprovalIntent = "approve" | "decline";

/**
 * An option's trailing note: "Yes (Recommended)", "No — skip it". Agents
 * annotate their choices, and the note is guidance about the option rather
 * than part of what anyone says out loud. Dropped for both matching a reply
 * and reading the choices aloud.
 */
const LABEL_NOTE = /\s*[([][^)\]]*[)\]]\s*$|\s+[—–-]\s+.*$/;

export function optionSpoken(option: string): string {
  const trimmed = option.trim().replace(LABEL_NOTE, "").trim();
  return trimmed || option.trim();
}

/**
 * Words, lowercased, punctuation dropped. "Yes, go ahead!" → "yes go ahead".
 * Marks stay: Devanagari vowel signs are combining marks, and dropping them
 * would break every Hindi word into consonant fragments.
 */
export function normalizeSpoken(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Where a phrase starts in the word list, or -1. Whole words only. */
function phraseAt(words: string[], phrase: string): number {
  const parts = phrase.split(" ");
  for (let i = 0; i + parts.length <= words.length; i++) {
    if (parts.every((p, k) => words[i + k] === p)) return i;
  }
  return -1;
}

function firstOf(words: string[], phrases: string[]): number {
  const found = phrases.map((p) => phraseAt(words, p)).filter((i) => i >= 0);
  return found.length ? Math.min(...found) : -1;
}

/**
 * firstOf for a script with no spaces, where the transcript has no words to
 * compare. A phrase that opens the utterance is at 0; one found anywhere
 * later is reported past the lead, so it can veto an opening yes
 * ("はい、やめてください") but never answer on its own.
 */
function firstSpaceless(words: string[], phrases: string[]): number {
  const run = words.join("");
  let best = -1;
  for (const p of phrases) {
    const at = run.indexOf(p.replaceAll(" ", ""));
    if (at === 0) return 0;
    if (at > 0) best = 3;
  }
  return best;
}

function earliest(a: number, b: number): number {
  return a < 0 || (b >= 0 && b < a) ? b : a;
}

/**
 * A spoken answer to an approval card, or null to leave it open.
 *
 * The intent has to lead: "yes, go ahead" approves, while "I'll think about
 * whether to say yes" does not, because a decision that consequential should
 * not be read out of the middle of a sentence. An utterance carrying both a
 * yes and a no is always null. English words always count alongside the
 * agent's Speak language, since people answering in Hindi or Spanish still
 * say "okay" and "cancel".
 */
export function matchApproval(text: string, language = DEFAULT_SPEAK_LANGUAGE): ApprovalIntent | null {
  const words = normalizeSpoken(text).split(" ").filter(Boolean);
  if (words.length === 0) return null;
  const lang = speakLanguage(language);
  const english = speakLanguage(DEFAULT_SPEAK_LANGUAGE);
  let firstApprove = firstOf(words, english.approve);
  let firstDecline = firstOf(words, english.decline);
  if (lang.code !== english.code) {
    const find = lang.spaceless ? firstSpaceless : firstOf;
    firstApprove = earliest(firstApprove, find(words, lang.approve));
    firstDecline = earliest(firstDecline, find(words, lang.decline));
  }
  if (firstApprove >= 0 && firstDecline >= 0) return null;
  const at = firstApprove >= 0 ? firstApprove : firstDecline;
  if (at < 0 || at > 2) return null;
  return firstApprove >= 0 ? "approve" : "decline";
}

/**
 * Which of a card's options was spoken, or null. An exact label wins; failing
 * that the label has to appear in the utterance, and only one may.
 */
export function matchOption(text: string, labels: string[], language = DEFAULT_SPEAK_LANGUAGE): number | null {
  const spoken = normalizeSpoken(text);
  if (!spoken) return null;
  // Without spaces there are no whole words to line up, so the label only
  // has to appear in what was said.
  const run = speakLanguage(language).spaceless ? spoken.replaceAll(" ", "") : null;
  const normalized = labels.map((l) => normalizeSpoken(optionSpoken(l)));
  const exact = normalized.findIndex((l) => l && l === spoken);
  if (exact >= 0) return exact;
  const words = spoken.split(" ").filter(Boolean);
  // Either direction. The label may appear inside a longer reply ("let's
  // send the email"), or the reply may be the leading words of a longer
  // label — "Yes." against "Yes, recommend it", which is how people
  // actually answer a yes/no card.
  const contained = normalized
    .map((l, i) =>
      l &&
      (run?.includes(l.replaceAll(" ", "")) ||
        phraseAt(words, l) >= 0 ||
        phraseAt(l.split(" ").filter(Boolean), spoken) === 0)
        ? i
        : -1,
    )
    .filter((i) => i >= 0);
  return contained.length === 1 ? contained[0] : null;
}
