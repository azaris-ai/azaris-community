import { fixedFilePurpose, sectionHelp } from "@/lib/file-notes";
import type { FileNode, SharedSkill, SkillOrigin } from "@/lib/types";

// The Files tab's vocabulary: which section a file belongs to and what that
// section is for, plus the grouping and filtering behind the skills browser.
// Pure so it is unit-tested apart from React.

export const SECTION_ORDER = [
  "identity",
  "instructions",
  "memory",
  "skills",
  "integrations",
  "system",
] as const;

export type SectionKey = (typeof SECTION_ORDER)[number] | "other";

export interface SectionMeta {
  label: string;
  /** One line under the section name. `{agent}` is replaced by the name. */
  blurb: string;
  /** The longer story, behind the info tip. */
  help: string;
}

export const SECTIONS: Record<SectionKey, SectionMeta> = {
  identity: {
    label: "Identity",
    blurb: "Who {agent} is, and what it knows about you.",
    help: sectionHelp.identity,
  },
  instructions: {
    label: "Instructions",
    blurb: "Rules {agent} follows in every conversation.",
    help: sectionHelp.instructions,
  },
  memory: {
    label: "Memory",
    blurb: "Notes {agent} writes for itself.",
    help: sectionHelp.memory,
  },
  skills: {
    label: "Skills",
    blurb: "Playbooks {agent} can follow, and where each one came from.",
    help: sectionHelp.skills,
  },
  integrations: {
    label: "Integrations",
    blurb: "How {agent} reaches the tools you connected.",
    help: "official.yaml is generated from the Integrations tab, so it is read-only here. Files under custom/ are connectors you or {agent} wrote by hand.",
  },
  system: {
    label: "System",
    blurb: "Runtime settings, managed by Azaris.",
    help: "config.yaml configures the Hermes runtime {agent} runs on. Azaris merges its own keys back in at every start, so it is read-only here.",
  },
  other: {
    label: "Other",
    blurb: "Files outside the usual sections.",
    help: "",
  },
};

export function sectionFor(category: string): SectionKey {
  return (SECTION_ORDER as readonly string[]).includes(category)
    ? (category as SectionKey)
    : "other";
}

/** The sections the tab shows. Integrations (generated from the
 * Integrations tab) and System (read-only runtime config) answer no
 * question a person has here, so they are not listed. Only the categories that have something worth editing appear. */
export const CUSTOMER_SECTIONS: readonly SectionKey[] = [
  "identity",
  "instructions",
  "memory",
  "skills",
];

export function visibleSections(): SectionKey[] {
  return [...CUSTOMER_SECTIONS];
}

/** Some files are listed by usefulness to the owner, not alphabet: HERMES.md
 * (their standing instructions) before the runtime's own notes, and the
 * notebook before what was archived from it. Everything else keeps path
 * order. */
const FIRST = [
  "Instructions/HERMES.md",
  "Instructions/AGENTS.md",
  "Instructions/.hermes.md",
  "Memory/MEMORY.md",
];

export function compareSectionNodes(a: FileNode, b: FileNode): number {
  const ia = FIRST.indexOf(a.display_path);
  const ib = FIRST.indexOf(b.display_path);
  if (ia !== -1 || ib !== -1) {
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  }
  return a.display_path.localeCompare(b.display_path);
}

/** Fill `{agent}` in section copy. */
export function sectionText(text: string, agentName: string): string {
  return text.replaceAll("{agent}", agentName);
}

/** One line on what a file is for, shown under its name. `nodes` is the
 * whole tree: which instructions are read can depend on the others. */
export function filePurpose(node: FileNode, nodes: FileNode[] = []): string | undefined {
  const fixed = fixedFilePurpose(node.display_path, nodes);
  if (fixed) return fixed;
  if (node.display_path.startsWith("Memory/memories/")) return "Archived note";
  if (node.display_path.startsWith("Integrations/custom/"))
    return "Custom connector";
  return undefined;
}

export function fileLeaf(displayPath: string): string {
  const parts = displayPath.split("/");
  return parts[parts.length - 1] || displayPath;
}

// ---------------------------------------------------------------------------
// Skills

/** The slug of the platform-managed documents skill, which the Documents
 * tab owns; the Files tab shows it but offers no share/remove. */
export const DOCUMENTS_SKILL = "reference-documents";

export interface SkillEntry {
  slug: string;
  /** Path under skills/, e.g. "software-development/karpathy-guidelines". */
  dir: string;
  /** The category folder ("" for a skill directly under skills/). */
  folder: string;
  origin: SkillOrigin;
  /** The SKILL.md node when the tree has it, else the first file. */
  manifest: FileNode;
  files: FileNode[];
  /** Owned by another tab (the documents skill). */
  managed: boolean;
}

export interface SkillFolder {
  key: string;
  label: string;
  skills: SkillEntry[];
}

export const ORIGIN_LABELS: Record<SkillOrigin, string> = {
  shared: "Shared",
  local: "This agent",
  bundled: "Azaris",
  template: "From template",
};

export const ORIGIN_HELP: Record<SkillOrigin, string> = {
  shared: "Shared with every agent on your account. Edits made on any agent reach all of them.",
  local: "Only on this agent: written by it, imported, or built here.",
  bundled: "Included with every Azaris agent. You can remove one; it stays gone until you add it again.",
  template: "Came with this agent's template and updates with it, so it can't be edited here.",
};

export type OriginFilter = SkillOrigin | "all";

/** Fold the Skills/ nodes of a tree into one entry per skill. */
export function groupSkills(nodes: FileNode[]): SkillEntry[] {
  const byDir = new Map<string, SkillEntry>();
  for (const node of nodes) {
    if (!node.skill || !node.skill_dir || !node.exists) continue;
    const dir = node.skill_dir;
    let entry = byDir.get(dir);
    if (!entry) {
      const slash = dir.lastIndexOf("/");
      entry = {
        slug: node.skill,
        dir,
        folder: slash === -1 ? "" : dir.slice(0, slash),
        origin: node.origin ?? "local",
        manifest: node,
        files: [],
        managed: node.skill === DOCUMENTS_SKILL,
      };
      byDir.set(dir, entry);
    }
    entry.files.push(node);
    if (fileLeaf(node.display_path) === "SKILL.md") entry.manifest = node;
    if (node.origin) entry.origin = node.origin;
  }
  return [...byDir.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

/** The group for Azaris's own skills: the ones it ships straight under
 * skills/. In with "No folder", last and closed, they look missing. */
export const AZARIS_GROUP = "@azaris";

/** The group a skill is listed under: its category folder, or for a skill
 * directly under skills/, Azaris when Azaris ships it and no folder
 * otherwise. */
export function folderKeyFor(skill: Pick<SkillEntry, "folder" | "origin">): string {
  return skill.folder === "" && skill.origin === "bundled" ? AZARIS_GROUP : skill.folder;
}

/** "software-development" reads as "Software development". */
export function folderLabel(folder: string): string {
  if (folder === AZARIS_GROUP) return "Azaris";
  if (!folder) return "No folder";
  const words = folder.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function skillFolders(skills: SkillEntry[]): SkillFolder[] {
  const map = new Map<string, SkillEntry[]>();
  for (const skill of skills) {
    const key = folderKeyFor(skill);
    const list = map.get(key) ?? [];
    list.push(skill);
    map.set(key, list);
  }
  const rank = (key: string) => (key === AZARIS_GROUP ? 0 : key === "" ? 2 : 1);
  return [...map.entries()]
    .sort(([a], [b]) => {
      // Azaris's own skills first; other folderless ones last: they are the
      // odd ones out, not a category.
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return a.localeCompare(b);
    })
    .map(([key, list]) => ({
      key,
      label: folderLabel(key),
      skills: list.sort((a, b) => a.slug.localeCompare(b.slug)),
    }));
}

export function filterSkills(
  skills: SkillEntry[],
  filter: OriginFilter,
  query: string,
): SkillEntry[] {
  const q = query.trim().toLowerCase();
  return skills.filter(
    (s) =>
      (filter === "all" || s.origin === filter) &&
      (q === "" || s.slug.toLowerCase().includes(q) || s.folder.toLowerCase().includes(q)),
  );
}

export function originCounts(skills: SkillEntry[]): Record<OriginFilter, number> {
  const counts: Record<OriginFilter, number> = { all: 0, shared: 0, local: 0, bundled: 0, template: 0 };
  for (const s of skills) {
    counts.all++;
    counts[s.origin]++;
  }
  return counts;
}

export function skillForPath(
  skills: SkillEntry[],
  displayPath: string | null,
): SkillEntry | undefined {
  if (!displayPath) return undefined;
  return skills.find((s) => s.files.some((f) => f.display_path === displayPath));
}

/** Skills the owner removed from this agent, by where they came from: the
 * "add back" lists. */
export function removedSkills(skills: SharedSkill[], origin: "shared" | "bundled"): SharedSkill[] {
  return skills.filter((s) => s.excluded && !s.on_agent && (s.origin ?? "shared") === origin);
}

/** One sentence for a share/unshare fan-out outcome. */
export function summarizeFanOut(
  verb: "Shared with" | "Removed from",
  results: { name: string; status: string }[],
): string {
  const now = results.filter((r) => r.status === "ok");
  const later = results.filter(
    (r) => r.status === "asleep" || r.status === "queued" || r.status === "unavailable",
  );
  const own = results.filter((r) => r.status === "own");
  const failed = results.filter((r) => r.status === "error");
  const parts: string[] = [];
  if (now.length > 0) parts.push(`${verb} ${nameList(now.map((r) => r.name))}.`);
  if (later.length > 0)
    parts.push(
      `${nameList(later.map((r) => r.name))} ${later.length === 1 ? "is" : "are"} asleep and ${later.length === 1 ? (verb === "Shared with" ? "gets it" : "loses it") : verb === "Shared with" ? "get it" : "lose it"} at the next start.`,
    );
  if (own.length > 0)
    parts.push(
      `${nameList(own.map((r) => r.name))} already ${own.length === 1 ? "has its" : "have their"} own skill with this name, which stays.`,
    );
  if (failed.length > 0)
    parts.push(`Couldn't reach ${nameList(failed.map((r) => r.name))}; try again.`);
  if (parts.length === 0) return "No other agents to update.";
  return parts.join(" ");
}

function nameList(names: string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}
