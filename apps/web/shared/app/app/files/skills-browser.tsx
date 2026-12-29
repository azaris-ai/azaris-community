"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ChevronRight,
  Folder,
  FolderOpen,
  Loader2,
  Moon,
  Package,
  Plus,
  Search,
  LayoutTemplate,
  User,
  Users,
  X,
} from "lucide-react";

import {
  ORIGIN_HELP,
  ORIGIN_LABELS,
  filterSkills,
  groupSkills,
  originCounts,
  removedSkills,
  folderKeyFor,
  skillFolders,
  skillForPath,
  type OriginFilter,
  type SkillEntry,
} from "@/lib/agent-skills";
import type { FileNode, SharedSkill, SkillOrigin } from "@/lib/types";
import { cn } from "@/lib/utils";
import { UnsavedDot } from "./unsaved-dot";

const ORIGIN_ICONS: Record<SkillOrigin, typeof Users> = {
  shared: Users,
  local: User,
  bundled: Package,
  template: LayoutTemplate,
};

// OriginMark is the one glyph that says where a skill came from. The filter
// chips use the same glyphs, so the chips double as the legend.
export function OriginMark({
  origin,
  className,
}: {
  origin: SkillOrigin;
  className?: string;
}) {
  const Icon = ORIGIN_ICONS[origin];
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-3.5 shrink-0",
        origin === "shared" ? "text-primary" : "text-muted-foreground/70",
        className,
      )}
    />
  );
}

// SkillsBrowser lists an agent's skills by category folder, filtered by
// origin and search, with the skills removed from this agent at the bottom
// so they can be added back.
export function SkillsBrowser({
  nodes,
  sharedSkills,
  selectedPath,
  onSelect,
  onHover,
  agentName,
  live,
  addingDir,
  onAddBack,
  unsaved,
}: {
  nodes: FileNode[];
  sharedSkills: SharedSkill[];
  selectedPath: string | null;
  onSelect: (node: FileNode) => void;
  onHover?: (node: FileNode) => void;
  agentName: string;
  live: boolean;
  addingDir: string | null;
  onAddBack: (skill: SharedSkill) => void;
  unsaved?: ReadonlySet<string>;
}) {
  const skills = useMemo(() => groupSkills(nodes), [nodes]);
  const counts = useMemo(() => originCounts(skills), [skills]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<OriginFilter>("all");
  const visible = useMemo(
    () => filterSkills(skills, filter, query),
    [skills, filter, query],
  );
  const folders = useMemo(() => skillFolders(visible), [visible]);
  const narrowing = filter !== "all" || query.trim() !== "";

  // Every folder starts closed: eighty skills in a
  // dozen folders read as a list of folders, not a wall. The selected
  // skill's folder opens itself, and a search or filter expands them all.
  const [open, setOpen] = useState<Set<string>>(new Set());

  // The selected skill's folder stays reachable.
  useEffect(() => {
    const skill = skillForPath(skills, selectedPath);
    if (!skill) return;
    const key = folderKeyFor(skill);
    setOpen((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  }, [selectedPath, skills]);

  const selected = skillForPath(skills, selectedPath);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-2">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/60" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search skills"
            aria-label="Search skills"
            className="h-8 w-full rounded-md border border-border bg-input/30 pl-8 pr-7 text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </label>
      </div>

      <div
        role="radiogroup"
        aria-label="Show skills from"
        className="flex flex-wrap gap-1 px-3 pb-2"
      >
        {(["all", "shared", "local", "bundled", "template"] as OriginFilter[])
          .filter((key) => key !== "template" || counts.template > 0)
          .map((key) => {
          const active = filter === key;
          return (
            <button
              key={key}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setFilter(key)}
              title={key === "all" ? "Every skill on this agent" : ORIGIN_HELP[key]}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors",
                active
                  ? "border-primary/40 bg-primary/10 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {key !== "all" && <OriginMark origin={key} className="size-3" />}
              {key === "all" ? "All" : ORIGIN_LABELS[key]}
              <span className="tabular-nums text-muted-foreground/70">
                {counts[key]}
              </span>
            </button>
          );
        })}
      </div>

      {!live && (
        <p className="flex items-start gap-1.5 px-3 pb-2 text-[11px] leading-4 text-muted-foreground">
          <Moon className="mt-0.5 size-3 shrink-0" />
          {agentName} is asleep, so this is the last list it reported.
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {skills.length === 0 ? (
          <p className="px-2 py-3 text-[13px] text-muted-foreground">
            No skills yet. Ask {agentName} to write one, or import a .hermes
            folder.
          </p>
        ) : visible.length === 0 ? (
          <div className="px-2 py-6 text-center">
            <p className="text-[13px] text-foreground">No skills match</p>
            <p className="mt-1 text-[12px] text-muted-foreground">
              Try another name, or show all origins.
            </p>
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
              className="mt-3 inline-flex h-7 items-center rounded-md border border-border px-2.5 text-[12px] text-foreground hover:bg-muted/40"
            >
              Show everything
            </button>
          </div>
        ) : (
          <ul className="space-y-0.5">
            {folders.map((folder) => {
              const isOpen = narrowing || open.has(folder.key);
              return (
                <li key={folder.key || "__flat"}>
                  <button
                    type="button"
                    onClick={() =>
                      setOpen((prev) => {
                        const next = new Set(prev);
                        if (next.has(folder.key)) next.delete(folder.key);
                        else next.add(folder.key);
                        return next;
                      })
                    }
                    aria-expanded={isOpen}
                    className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
                  >
                    <ChevronRight
                      className={cn(
                        "size-3 shrink-0 text-muted-foreground/50 transition-transform",
                        isOpen && "rotate-90",
                      )}
                    />
                    {isOpen ? (
                      <FolderOpen className="size-3.5 shrink-0 fill-primary/10 text-primary/80" />
                    ) : (
                      <Folder className="size-3.5 shrink-0 text-muted-foreground/70" />
                    )}
                    <span className="flex-1 truncate text-[13px]">
                      {folder.label}
                    </span>
                    <span className="text-[11px] tabular-nums text-muted-foreground/60">
                      {folder.skills.length}
                    </span>
                  </button>
                  {isOpen && (
                    <ul className="space-y-0.5">
                      {folder.skills.map((skill) => (
                        <SkillRow
                          key={skill.dir}
                          skill={skill}
                          active={selected?.dir === skill.dir}
                          unsaved={skill.files.some((f) => unsaved?.has(f.display_path))}
                          onSelect={() => onSelect(skill.manifest)}
                          onHover={() => onHover?.(skill.manifest)}
                        />
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!narrowing && (["shared", "bundled"] as const).map((origin) => {
          const removed = removedSkills(sharedSkills, origin);
          return removed.length > 0 && (
          <div key={origin} className="mt-4 border-t border-border pt-3">
            <p className="px-2 text-[12px] text-muted-foreground">
              {ORIGIN_LABELS[origin]} skills not on {agentName}
            </p>
            <ul className="mt-1 space-y-0.5">
              {removed.map((skill) => (
                <li
                  key={skill.dir}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5"
                >
                  <OriginMark origin={origin} className="text-muted-foreground/50" />
                  <span className="min-w-0 flex-1">
                    <span title={skill.dir} className="block truncate text-[13px] text-muted-foreground">
                      {skill.slug}
                    </span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Add ${skill.slug} back`}
                    disabled={addingDir !== null}
                    onClick={() => onAddBack(skill)}
                    className="inline-flex h-6 items-center gap-1 rounded-md border border-border px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
                  >
                    {addingDir === skill.dir ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <Plus className="size-3" />
                    )}
                    Add back
                  </button>
                </li>
              ))}
            </ul>
          </div>
        );
        })}
      </div>
    </div>
  );
}

function SkillRow({
  skill,
  active,
  unsaved,
  onSelect,
  onHover,
}: {
  skill: SkillEntry;
  active: boolean;
  unsaved: boolean;
  onSelect: () => void;
  onHover: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        onPointerEnter={onHover}
        onFocus={onHover}
        title={`${skill.dir} · ${ORIGIN_LABELS[skill.origin]}`}
        className={cn(
          "flex w-full items-center gap-2 rounded-md py-1.5 pl-7 pr-2 text-left transition-colors",
          active
            ? "bg-primary/10 text-foreground"
            : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
        )}
      >
        <OriginMark origin={skill.origin} />
        <span className="flex-1 truncate text-[13px]">{skill.slug}</span>
        {unsaved && <UnsavedDot />}
        {skill.managed && (
          <span className="text-[10px] text-muted-foreground/70">Documents</span>
        )}
      </button>
    </li>
  );
}
