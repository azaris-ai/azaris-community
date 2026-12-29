"use client";

import { FileText, Lock } from "lucide-react";

import { InfoTip } from "@/app/_components/ui/info-tip";
import {
  SECTIONS,
  fileLeaf,
  filePurpose,
  sectionText,
  type SectionKey,
} from "@/lib/agent-skills";
import type { FileNode, SharedSkill } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SkillsBrowser } from "./skills-browser";
import { UnsavedDot } from "./unsaved-dot";

// SectionPane shows one section: what it is for, then its files. Every
// section explains itself in one line, with the longer story behind the
// info tip, so nobody has to know what a SOUL.md is before opening one.
export function SectionPane({
  section,
  agentName,
  nodes,
  selectedPath,
  onSelect,
  onHover,
  live,
  sharedSkills,
  addingDir,
  onAddBack,
  unsaved,
}: {
  section: SectionKey;
  agentName: string;
  nodes: FileNode[];
  selectedPath: string | null;
  onSelect: (node: FileNode) => void;
  /** Pointer over a row: a chance to warm the file before the click. */
  onHover?: (node: FileNode) => void;
  live: boolean;
  sharedSkills: SharedSkill[];
  /** The folder of the skill being added back. */
  addingDir: string | null;
  onAddBack: (skill: SharedSkill) => void;
  /** The files with an unsaved edit. */
  unsaved?: ReadonlySet<string>;
}) {
  const meta = SECTIONS[section];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="px-4 pb-2 pt-3">
        <div className="flex items-center gap-1.5">
          <h2 className="text-[15px] font-semibold text-foreground">
            {meta.label}
          </h2>
          {meta.help && (
            <InfoTip label={`About ${meta.label.toLowerCase()}`}>
              {sectionText(meta.help, agentName)}
            </InfoTip>
          )}
        </div>
        <p className="mt-0.5 text-[12px] leading-5 text-muted-foreground">
          {sectionText(meta.blurb, agentName)}
        </p>
      </div>

      {section === "skills" ? (
        <SkillsBrowser
          nodes={nodes}
          sharedSkills={sharedSkills}
          selectedPath={selectedPath}
          onSelect={onSelect}
          onHover={onHover}
          agentName={agentName}
          live={live}
          addingDir={addingDir}
          onAddBack={onAddBack}
          unsaved={unsaved}
        />
      ) : nodes.length === 0 ? (
        <p className="px-4 py-3 text-[13px] text-muted-foreground">
          Nothing here yet.
        </p>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {nodes.map((node) => {
            const active = node.display_path === selectedPath;
            const purpose = filePurpose(node, nodes);
            return (
              <li key={node.display_path}>
                <button
                  type="button"
                  onClick={() => onSelect(node)}
                  onPointerEnter={() => onHover?.(node)}
                  onFocus={() => onHover?.(node)}
                  title={node.display_path}
                  className={cn(
                    "flex w-full items-start gap-2.5 rounded-md px-2 py-2 text-left transition-colors",
                    active
                      ? "bg-primary/10 text-foreground"
                      : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                  )}
                >
                  <FileText
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0",
                      node.exists ? "opacity-70" : "opacity-30",
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block truncate text-[13px]",
                        active ? "text-foreground" : "text-foreground/90",
                        !node.exists && "italic text-muted-foreground/60",
                      )}
                    >
                      {fileLeaf(node.display_path)}
                    </span>
                    {(purpose || !node.exists) && (
                      <span className="block truncate text-[11px] leading-4 text-muted-foreground/80">
                        {node.exists ? purpose : "Not written yet"}
                      </span>
                    )}
                  </span>
                  {unsaved?.has(node.display_path) && (
                    <span className="mt-1.5">
                      <UnsavedDot />
                    </span>
                  )}
                  {!node.editable_by_customer && (
                    <Lock className="mt-1 size-3 shrink-0 text-muted-foreground/40" />
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
