// The agent's notebook: MEMORY.md, its durable notes, and USER.md, what it
// knows about its owner. Each app reads the two in its own memory-api.ts.

// The caps Hermes enforces on each file, in characters of the §-joined
// entries. The app writes them into the agent's config.yaml; the numbers must
// stay in step or the meter lies.
export const MEMORY_CHAR_LIMIT = 6000;
export const USER_CHAR_LIMIT = 3000;

export interface NotebookUsage {
  chars: number;
  limit: number;
}

/** How full each notebook file is; only known when the live files were read. */
export interface NotebookCapacity {
  memory: NotebookUsage;
  user: NotebookUsage;
}

/** What each notebook file held when it was read live, or null when that
 * file was not read live (the machine unreachable, that one read failing,
 * or the lagging profile copy standing in). A null file is unknown, not
 * empty: nothing may be judged missing from it. */
export interface NotebookFiles {
  memory: string[] | null;
  user: string[] | null;
}

/** What Hermes joins entries with (tools/memory_tool_store.py, ENTRY_DELIMITER). */
const ENTRY_DELIMITER = "\n§\n";

/** Characters Hermes counts against a file's cap, counted exactly its way
 * (tools/memory_tool_store.py, _parse_entries + _char_count): split on the
 * full delimiter, trim, drop empties and duplicates, join, count code points.
 *
 * Deliberately NOT parseMemories: that leaves out the instructions some
 * agents' files start with, and Hermes does not. They stay out of the list,
 * and still count. */
export function notebookChars(raw: string): number {
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const part of raw.split(ENTRY_DELIMITER)) {
    const t = part.trim();
    if (!t || seen.has(t)) continue;
    seen.add(t);
    entries.push(t);
  }
  // Python len() counts code points; JS .length counts UTF-16 units.
  return Array.from(entries.join(ENTRY_DELIMITER)).length;
}

// Some agents' MEMORY.md started with instructions for the agent, which end
// with this bullet. They are no memory, so the list leaves them out.
const SEED_TEMPLATE_MARKER = "Durable long-term memory belongs here";
const SEED_TEMPLATE_END = "- one-off temporary details";

/** The notes in one notebook file. Hermes' memory tool stores them as plain
 * text with a line that holds only "§" between two; a file nobody wrote with
 * the tool may hold a bullet list instead. */
export function parseMemories(raw: string): string[] {
  let content = raw.replace(/\r\n?/g, "\n");
  if (content.includes(SEED_TEMPLATE_MARKER)) {
    const end = content.indexOf(SEED_TEMPLATE_END);
    if (end >= 0) content = content.slice(end + SEED_TEMPLATE_END.length);
  }
  // Only a line of its own: "Under §5" is part of a note.
  const parts = content.split(/^[ \t]*§[ \t]*$/m);
  if (parts.length > 1) return parts.map((s) => s.trim()).filter((s) => s && !isHeading(s));
  const bullets = content
    .split("\n")
    .map((l) => /^\s*[-*]\s+(.+)$/.exec(l)?.[1].trim() ?? "")
    .filter(Boolean);
  if (bullets.length) return bullets;
  // With one note there is no delimiter yet.
  const single = content.replace(/^#{1,6} .*$/gm, "").trim();
  return single ? [single] : [];
}

/** Headings and nothing under them, or what is left of the file's own head. */
function isHeading(text: string): boolean {
  return /^# (MEMORY|USER)\.md\b/.test(text) || !text.replace(/^#{1,6} .*$/gm, "").trim();
}

/** Every note once, even when both files hold it. */
export function dedupeEntries(entries: string[]): string[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const key = e.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What the Memories page shows of the notebook. */
export interface Notebook {
  entries: string[];
  /** False for a saved copy, read while the agent's computer is asleep. */
  live: boolean;
  capacity?: NotebookCapacity;
  files: NotebookFiles;
}
