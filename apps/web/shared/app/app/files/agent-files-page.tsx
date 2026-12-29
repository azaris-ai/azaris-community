"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderTree, Sparkles } from "lucide-react";

import { useToast } from "@/app/_components/toast";
import { UpdatingIndicator } from "@/app/_components/ui/updating-indicator";
import { FilesSkeleton } from "./files-skeleton";
import { addSharedSkill, apiErrorMessage } from "@/lib/agent-files";
import {
  compareSectionNodes,
  groupSkills,
  sectionFor,
  skillForPath,
  visibleSections,
  type SectionKey,
} from "@/lib/agent-skills";
import { unsavedPaths, useFileDrafts } from "@/lib/file-drafts";
import { fileContentOptions, filesTreeOptions, preferredFilePath } from "@/lib/queries/files";
import { isAgentResource, queryKeys } from "@/lib/query-keys";
import type { FileNode, SharedSkill } from "@/lib/types";
import { cn } from "@/lib/utils";
import { FileEditor } from "./file-editor";
import { RuntimeFiles } from "./runtime-files";
import { SectionPane } from "./section-pane";
import { SectionRail } from "./section-rail";
import { SkillActions } from "./skill-actions";

type FilesView = "profile" | "runtime";

// AgentFilesPage is what an agent is made of, laid out in three panes: the
// sections on the left (identity, instructions, memory, skills), the chosen
// section's files in the middle with a line on what they are for, and the
// editor on the right. Skills get their own browser: origin filters,
// category folders, and share/remove. The Live view is the raw filesystem
// for looking under the hood.
//
// Data comes from the query cache (lib/queries/files.ts): returning to the
// tab or to an agent paints from cache and revalidates in the background.
// Key it on the agent, so a switch resets selection and section and can never
// show one agent's files under another's name.
export function AgentFilesPage({
  agentId,
  agentName = "your agent",
  loading: agentLoading = false,
  hasOtherAgents,
  live,
  tools,
  notice,
  start = "identity",
}: {
  agentId: string | null;
  agentName?: string;
  loading?: boolean;
  hasOtherAgents: boolean;
  /** The agent has a computer of its own whose files can be browsed. */
  live: boolean;
  /** Buttons beside the view switch, e.g. an import. */
  tools?: React.ReactNode;
  /** Stands in for the files of an agent that keeps them elsewhere. */
  notice?: React.ReactNode;
  /** The section to open. */
  start?: SectionKey;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();

  const treeQuery = useQuery({
    ...filesTreeOptions(agentId ?? ""),
    enabled: Boolean(agentId) && !notice,
  });
  const tree = treeQuery.data;

  const [section, setSection] = useState<SectionKey>(start);
  // undefined = the tab's default file; null = nothing (the skills browser
  // before a pick); a string = what the user chose.
  const [chosenPath, setChosenPath] = useState<string | null | undefined>(
    start === "skills" ? null : undefined,
  );
  // Narrow screens show either the section pane or the editor; a tap on a
  // file opens the editor, its back arrow returns.
  const [editorOpen, setEditorOpen] = useState(false);
  const [view, setView] = useState<FilesView>("profile");
  const [addingDir, setAddingDir] = useState<string | null>(null);

  const effectiveView: FilesView = live ? view : "profile";
  const [drafts] = useFileDrafts(agentId ?? "");
  const unsaved = useMemo(() => unsavedPaths(drafts), [drafts]);

  // This agent's tree changed (a save, an import, a removed skill).
  const invalidateTree = useCallback(async () => {
    if (!agentId) return;
    await queryClient.invalidateQueries({ queryKey: queryKeys.files(agentId) });
  }, [agentId, queryClient]);
  // A shared skill changed: every agent's tree is stale, not just this one.
  const invalidateAllTrees = useCallback(async () => {
    await queryClient.invalidateQueries({
      predicate: (q) => isAgentResource(q.queryKey, "files"),
    });
  }, [queryClient]);
  // Warm a file's content on hover so the click paints instantly.
  const prefetchContent = useCallback(
    (node: FileNode) => {
      if (!agentId || !node.exists) return;
      void queryClient.prefetchQuery(fileContentOptions(agentId, node.display_path));
    },
    [agentId, queryClient],
  );

  const nodes = useMemo(() => tree?.files ?? [], [tree]);
  const counts = useMemo(() => {
    const out: Partial<Record<SectionKey, number>> = {};
    for (const node of nodes) {
      if (!node.exists) continue;
      const key = sectionFor(node.category);
      out[key] = (out[key] ?? 0) + 1;
    }
    // Skills count skills, not files: a skill with references is still one.
    out.skills = groupSkills(nodes).length;
    return out;
  }, [nodes]);
  const sectionKeys = useMemo(() => visibleSections(), []);
  const sectionNodes = useMemo(
    () =>
      nodes
        .filter((n) => sectionFor(n.category) === section)
        .sort(compareSectionNodes),
    [nodes, section],
  );
  const skills = useMemo(() => groupSkills(nodes), [nodes]);
  // A chosen file that vanished from the tree (a removed skill) falls back
  // to the default; the default itself is derived from the tree, never
  // stored, so a refetch can't leave a stale choice behind.
  const selectedPath = useMemo(() => {
    if (chosenPath === null) return null;
    if (chosenPath && nodes.some((n) => n.display_path === chosenPath)) return chosenPath;
    return preferredFilePath(tree);
  }, [chosenPath, nodes, tree]);
  const selectedNode =
    nodes.find((n) => n.display_path === selectedPath) ?? null;
  const selectedSkill = skillForPath(skills, selectedPath);

  function pickSection(key: SectionKey) {
    setSection(key);
    setEditorOpen(false);
    const inSection =
      selectedNode !== null && sectionFor(selectedNode.category) === key;
    if (inSection) return;
    if (key === "skills") {
      setChosenPath(null);
      return;
    }
    const inKey = nodes
      .filter((n) => sectionFor(n.category) === key)
      .sort(compareSectionNodes);
    const first =
      inKey.find((n) => n.exists && n.editable_by_customer) ??
      inKey.find((n) => n.exists) ??
      inKey[0];
    setChosenPath(first?.display_path ?? null);
  }

  function select(node: FileNode) {
    setChosenPath(node.display_path);
    setSection(sectionFor(node.category));
    setEditorOpen(true);
  }

  async function addBack({ slug, dir }: SharedSkill) {
    if (!agentId) return;
    setAddingDir(dir);
    try {
      const res = await addSharedSkill(agentId, slug, dir);
      toast({
        title: `Added ${slug} back to ${agentName}`,
        description:
          res.status === "ok"
            ? "It's on the agent now."
            : `${agentName} is asleep, so it arrives at the next start.`,
      });
      await invalidateTree();
    } catch (err) {
      toast({
        title: `Couldn't add ${slug} back`,
        description: apiErrorMessage(err, "Try again in a moment."),
      });
    } finally {
      setAddingDir(null);
    }
  }

  return (
    <div className="flex h-full flex-col bg-background">
      <header className="border-b border-border px-6 py-4">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
          <div className="min-w-0 flex-[1_1_15rem]">
            <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-foreground">
              Files
              {treeQuery.isFetching && !treeQuery.isPending && <UpdatingIndicator />}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {effectiveView === "profile"
                ? `What ${agentName} is made of. Every edit keeps a history.`
                : `The live files on ${agentName}'s running machine — what it is actually using right now.`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {effectiveView === "profile" && tools}
            {live && (
              <div className="inline-flex rounded-lg border border-border bg-input/30 p-0.5 text-[12px] font-medium">
                <button
                  type="button"
                  aria-pressed={effectiveView === "profile"}
                  onClick={() => setView("profile")}
                  className={tabClass(effectiveView === "profile")}
                >
                  Profile
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveView === "runtime"}
                  onClick={() => setView("runtime")}
                  className={tabClass(effectiveView === "runtime")}
                >
                  Live
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* The panes fit the page, which the sidebars leave less of than the
          window: a container, not a breakpoint. */}
      <div className="@container flex min-h-0 flex-1 flex-col">
        {effectiveView === "runtime" ? (
          agentId ? (
            <RuntimeFiles agentId={agentId} />
          ) : agentLoading ? (
            <FilesSkeleton />
          ) : (
            <Note>No agent is selected.</Note>
          )
        ) : notice ? (
          <Note>{notice}</Note>
        ) : !agentId && !agentLoading ? (
          <Note>No agent is selected.</Note>
        ) : !tree ? (
          treeQuery.error ? (
            <div className="m-6 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
              {apiErrorMessage(treeQuery.error, "Failed to load files.")}
            </div>
          ) : (
            <FilesSkeleton />
          )
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col @2xl:flex-row">
            <SectionRail
              keys={sectionKeys}
              counts={counts}
              active={section}
              onSelect={pickSection}
              unsaved={new Set(nodes.filter((n) => unsaved.has(n.display_path)).map((n) => sectionFor(n.category)))}
            />
            <div className="flex min-h-0 min-w-0 flex-1">
              <aside
                className={cn(
                  "w-full shrink-0 @2xl:flex @2xl:w-60 @5xl:w-80 @2xl:flex-col @2xl:border-r @2xl:border-border",
                  editorOpen ? "hidden" : "flex flex-col",
                )}
              >
                <SectionPane
                  section={section}
                  agentName={agentName}
                  nodes={sectionNodes}
                  selectedPath={selectedPath}
                  onSelect={select}
                  onHover={prefetchContent}
                  live={tree.live}
                  sharedSkills={tree.can_manage === false ? [] : tree.shared_skills}
                  addingDir={addingDir}
                  onAddBack={(skill) => void addBack(skill)}
                  unsaved={unsaved}
                />
              </aside>
              <main
                className={cn(
                  "min-w-0 flex-1 @2xl:block",
                  editorOpen ? "block" : "hidden",
                )}
              >
                {selectedNode && agentId ? (
                  <FileEditor
                    key={selectedNode.display_path}
                    agentId={agentId}
                    node={selectedNode}
                    onSaved={() => void invalidateTree()}
                    onBack={() => setEditorOpen(false)}
                    toolbar={
                      selectedSkill ? (
                        <SkillActions
                          agentId={agentId}
                          agentName={agentName}
                          skill={selectedSkill}
                          canShare={tree.can_share ?? hasOtherAgents}
                          canManage={tree.can_manage}
                          onChanged={() => void invalidateAllTrees()}
                        />
                      ) : undefined
                    }
                  />
                ) : (
                  <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
                    {section === "skills" ? (
                      <Sparkles className="size-8 opacity-40" />
                    ) : (
                      <FolderTree className="size-8 opacity-40" />
                    )}
                    <p className="text-[13px]">
                      {section === "skills"
                        ? "Pick a skill to read or edit it."
                        : "Select a file to edit."}
                    </p>
                  </div>
                )}
              </main>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="m-6 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[13px] text-muted-foreground">
      {children}
    </div>
  );
}

function tabClass(active: boolean): string {
  return cn(
    "rounded-md px-2.5 py-1 transition-colors",
    active
      ? "bg-muted/60 text-foreground"
      : "text-muted-foreground hover:text-foreground",
  );
}
