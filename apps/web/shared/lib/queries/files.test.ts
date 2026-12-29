import { describe, expect, it } from "vitest";

import { newestFirst, preferredFilePath, withoutSkill } from "./files";
import type { FileNode, FilesTree } from "@/lib/types";

function node(display_path: string, extra: Partial<FileNode> = {}): FileNode {
  return {
    display_path,
    runtime_path: "/opt/data/" + display_path,
    category: "identity",
    editable_by_customer: true,
    max_bytes: 1,
    exists: true,
    size: 1,
    ...extra,
  };
}

describe("preferredFilePath", () => {
  it("opens the first existing editable file, else the first file", () => {
    const tree: FilesTree = {
      live: true,
      shared_skills: [],
      files: [
        node("System/config.yaml", { editable_by_customer: false }),
        node("Identity/USER.md", { exists: false }),
        node("Identity/SOUL.md"),
      ],
    };
    expect(preferredFilePath(tree)).toBe("Identity/SOUL.md");
    expect(
      preferredFilePath({ ...tree, files: [node("System/config.yaml", { editable_by_customer: false })] }),
    ).toBe("System/config.yaml");
    expect(preferredFilePath(undefined)).toBeNull();
    expect(preferredFilePath({ ...tree, files: [] })).toBeNull();
  });
});

describe("withoutSkill", () => {
  it("drops every file of the skill and nothing else", () => {
    const tree: FilesTree = {
      live: true,
      shared_skills: [],
      files: [
        node("Skills/skills/dev/k/SKILL.md", { skill: "k", skill_dir: "dev/k" }),
        node("Skills/skills/dev/k/references/a.md", { skill: "k", skill_dir: "dev/k" }),
        node("Skills/skills/dev/other/SKILL.md", { skill: "other", skill_dir: "dev/other" }),
        node("Identity/SOUL.md"),
      ],
    };
    expect(withoutSkill(tree, "dev/k").files.map((f) => f.display_path)).toEqual([
      "Skills/skills/dev/other/SKILL.md",
      "Identity/SOUL.md",
    ]);
  });
});

describe("newestFirst", () => {
  it("reverses without mutating", () => {
    const list = [1, 2, 3];
    expect(newestFirst(list)).toEqual([3, 2, 1]);
    expect(list).toEqual([1, 2, 3]);
  });
});
