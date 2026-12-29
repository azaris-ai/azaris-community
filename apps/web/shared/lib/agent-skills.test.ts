import { describe, expect, it } from "vitest";

import {
  AZARIS_GROUP,
  compareSectionNodes,
  filterSkills,
  folderKeyFor,
  folderLabel,
  groupSkills,
  originCounts,
  removedSkills,
  sectionFor,
  skillFolders,
  skillForPath,
  summarizeFanOut,
  visibleSections,
} from "./agent-skills";
import type { FileNode } from "@/lib/types";

function node(
  display_path: string,
  extra: Partial<FileNode> = {},
): FileNode {
  return {
    display_path,
    runtime_path: "/opt/data/" + display_path,
    category: display_path.startsWith("Skills/") ? "skills" : "identity",
    editable_by_customer: true,
    max_bytes: 1,
    exists: true,
    size: 10,
    ...extra,
  };
}

const tree: FileNode[] = [
  node("Identity/SOUL.md"),
  node("Skills/skills/software-development/karpathy/SKILL.md", {
    skill: "karpathy",
    skill_dir: "software-development/karpathy",
    origin: "local",
  }),
  node("Skills/skills/software-development/karpathy/references/a.md", {
    skill: "karpathy",
    skill_dir: "software-development/karpathy",
    origin: "local",
  }),
  node("Skills/skills/software-development/claude-code/SKILL.md", {
    skill: "claude-code",
    skill_dir: "software-development/claude-code",
    origin: "bundled",
  }),
  node("Skills/skills/productivity/airtable/SKILL.md", {
    skill: "airtable",
    skill_dir: "productivity/airtable",
    origin: "bundled",
  }),
  node("Skills/skills/notes/SKILL.md", {
    skill: "notes",
    skill_dir: "notes",
    origin: "shared",
  }),
  node("Skills/skills/reference-documents/SKILL.md", {
    skill: "reference-documents",
    skill_dir: "reference-documents",
    origin: "local",
  }),
  node("Skills/skills/gone/SKILL.md", {
    skill: "gone",
    skill_dir: "gone",
    exists: false,
  }),
];

describe("groupSkills", () => {
  it("folds files into one entry per skill and keeps the manifest", () => {
    const skills = groupSkills(tree);
    expect(skills.map((s) => s.slug)).toEqual([
      "notes",
      "airtable",
      "reference-documents",
      "claude-code",
      "karpathy",
    ]);
    const karpathy = skills.find((s) => s.slug === "karpathy")!;
    expect(karpathy.files).toHaveLength(2);
    expect(karpathy.manifest.display_path).toBe(
      "Skills/skills/software-development/karpathy/SKILL.md",
    );
    expect(karpathy.folder).toBe("software-development");
    expect(skills.find((s) => s.slug === "reference-documents")?.managed).toBe(true);
    expect(skills.find((s) => s.slug === "gone")).toBeUndefined();
  });
});

describe("folders and filters", () => {
  const skills = groupSkills(tree);

  it("groups by category folder with folderless skills last", () => {
    const folders = skillFolders(skills);
    expect(folders.map((f) => f.key)).toEqual([
      "productivity",
      "software-development",
      "",
    ]);
    expect(folders[1].label).toBe("Software development");
    expect(folderLabel("")).toBe("No folder");
  });

  it("lists Azaris's own skills first, as Azaris, and other folderless ones last", () => {
    const withOwn = groupSkills([
      ...tree,
      node("Skills/skills/avoid-ai-writing/SKILL.md", { skill: "avoid-ai-writing", skill_dir: "avoid-ai-writing", origin: "bundled" }),
      node("Skills/skills/review-queue/SKILL.md", { skill: "review-queue", skill_dir: "review-queue", origin: "bundled" }),
    ]);
    const folders = skillFolders(withOwn);
    expect(folders.map((f) => f.key)).toEqual([AZARIS_GROUP, "productivity", "software-development", ""]);
    expect(folders[0].label).toBe("Azaris");
    expect(folders[0].skills.map((s) => s.slug)).toEqual(["avoid-ai-writing", "review-queue"]);
    // A folderless skill the owner or agent made stays under No folder.
    expect(folders[3].skills.map((s) => s.slug)).toEqual(["notes", "reference-documents"]);
    expect(folderKeyFor({ folder: "", origin: "bundled" })).toBe(AZARIS_GROUP);
    expect(folderKeyFor({ folder: "", origin: "local" })).toBe("");
    expect(folderKeyFor({ folder: "productivity", origin: "bundled" })).toBe("productivity");
  });

  it("filters by origin and search", () => {
    expect(filterSkills(skills, "bundled", "").map((s) => s.slug)).toEqual([
      "airtable",
      "claude-code",
    ]);
    expect(filterSkills(skills, "all", "KARP").map((s) => s.slug)).toEqual(["karpathy"]);
    expect(filterSkills(skills, "all", "productivity").map((s) => s.slug)).toEqual([
      "airtable",
    ]);
    expect(filterSkills(skills, "shared", "zzz")).toEqual([]);
  });

  it("counts every origin", () => {
    expect(originCounts(skills)).toEqual({ all: 5, shared: 1, local: 2, bundled: 2, template: 0 });
  });

  it("finds the skill a file belongs to", () => {
    expect(
      skillForPath(skills, "Skills/skills/software-development/karpathy/references/a.md")
        ?.slug,
    ).toBe("karpathy");
    expect(skillForPath(skills, "Identity/SOUL.md")).toBeUndefined();
  });
});

describe("sections and fan-out copy", () => {
  it("maps categories to sections", () => {
    expect(sectionFor("skills")).toBe("skills");
    expect(sectionFor("weird")).toBe("other");
  });

  it("never lists the runtime-only sections", () => {
    expect(visibleSections()).toEqual(["identity", "instructions", "memory", "skills"]);
  });

  it("lists the customer's own instructions file first", () => {
    const sorted = [
      node("Instructions/.hermes.md"),
      node("Instructions/AGENTS.md"),
      node("Instructions/HERMES.md"),
      node("Memory/memories/b.md"),
      node("Memory/memories/a.md"),
    ].sort(compareSectionNodes);
    expect(sorted.map((n) => n.display_path)).toEqual([
      "Instructions/HERMES.md",
      "Instructions/AGENTS.md",
      "Instructions/.hermes.md",
      "Memory/memories/a.md",
      "Memory/memories/b.md",
    ]);
  });

  it("lists shared skills removed from this agent", () => {
    const shared = [
      { slug: "a", name: "A", description: "", dir: "a", on_agent: true, excluded: false, updated_at: "" },
      { slug: "b", name: "B", description: "", dir: "b", on_agent: false, excluded: true, updated_at: "" },
    ];
    expect(removedSkills(shared, "shared").map((s) => s.slug)).toEqual(["b"]);
    expect(removedSkills([{ ...shared[1], origin: "bundled" }], "bundled").map((s) => s.slug)).toEqual(["b"]);
  });

  it("summarises who got it now, later, or not at all", () => {
    expect(
      summarizeFanOut("Shared with", [
        { name: "Azaris", status: "ok" },
        { name: "Dev 2", status: "asleep" },
        { name: "Dev 3", status: "error" },
      ]),
    ).toBe(
      "Shared with Azaris. Dev 2 is asleep and gets it at the next start. Couldn't reach Dev 3; try again.",
    );
    expect(summarizeFanOut("Shared with", [{ name: "Moss", status: "own" }])).toBe(
      "Moss already has its own skill with this name, which stays.",
    );
    expect(summarizeFanOut("Removed from", [])).toBe("No other agents to update.");
    expect(
      summarizeFanOut("Shared with", [
        { name: "A", status: "ok" },
        { name: "B", status: "ok" },
        { name: "C", status: "ok" },
        { name: "D", status: "ok" },
      ]),
    ).toBe("Shared with A, B and 2 more.");
  });
});
