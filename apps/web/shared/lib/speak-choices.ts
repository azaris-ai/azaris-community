// How an agent talks in Speak, as Settings → Voice offers it. A product
// saves these its own way.

export type SpeakReplies = "quick" | "full";
export type SpeakProgress = "brief" | "thoughts" | "off";
export type SpeakThinking = "auto" | "none" | "low" | "medium" | "high";

export interface SpeakChoices {
  language: string;
  /** One of the voices the product offers for the language. */
  voice: string;
  replies: SpeakReplies;
  progress: SpeakProgress;
  thinking: SpeakThinking;
  /** Names and jargon it might mishear, a line each. As typed: an empty line
   * is one somebody is about to write. parseWords cleans them for saving. */
  words: string[];
}

type Choice<Value> = { value: Value; label: string; hint?: string };

// Quick replies trade depth for speed, and the words say so wherever the
// choice shows: people want to talk quickly and won't know which model is
// fast, but they should know a quick reply thinks less.
export const SPEAK_REPLIES: Choice<SpeakReplies>[] = [
  {
    value: "quick",
    label: "Quick replies (recommended)",
    hint: "Answers faster, but thinks less deeply than in chat: a smaller, quicker model, or its own with light thinking.",
  },
  {
    value: "full",
    label: "Full model (same as chat)",
    hint: "The model it uses in chat, thinking as it does there. Several seconds slower per reply.",
  },
];

export const SPEAK_PROGRESS: Choice<SpeakProgress>[] = [
  { value: "brief", label: "Short updates (recommended)", hint: "A few words now and then, like “I'm checking your calendar.”" },
  {
    value: "thoughts",
    label: "Think out loud",
    hint: "Reads its reasoning aloud as it works. It has more to say with Thinking in Speak at Medium or High.",
  },
  {
    value: "off",
    label: "Stay quiet",
    hint: "Says nothing until the reply. The thinking sound still plays unless you turn it off in Preferences.",
  },
];

export const SPEAK_THINKING: Choice<SpeakThinking>[] = [
  { value: "auto", label: "Auto (recommended)" },
  { value: "none", label: "None (fastest)" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

/** A recogniser takes a bounded list. */
export const MAX_SPEAK_WORDS = 25;

/** The words to save: blanks and duplicates are dropped. */
export function parseWords(lines: string[]): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const line of lines) {
    const word = line.trim().replace(/\s+/g, " ");
    const key = word.toLocaleLowerCase();
    if (!word || seen.has(key)) continue;
    seen.add(key);
    words.push(word);
  }
  return words;
}
