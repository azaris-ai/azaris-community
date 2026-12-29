import { queryOptions } from "@tanstack/react-query";

import {
  listFiles,
  listRevisions,
  listRuntimeFiles,
  readFile,
  readRuntimeFile,
} from "@/lib/agent-files";
import { queryKeys } from "@/lib/query-keys";
import type { FileNode, FilesTree } from "@/lib/types";

// The Files tab's queries. The tree is a machine round trip (30s fresh);
// file contents are heavier (60s, no focus refetch); revisions are cheap. A
// live file has no history, so it is always read again when it is opened:
// saving an old copy would undo what the agent wrote since.

export const filesTreeOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.files(agentId),
    queryFn: () => listFiles(agentId),
    staleTime: 30_000,
  });

export const fileContentOptions = (agentId: string, displayPath: string) =>
  queryOptions({
    queryKey: queryKeys.fileContent(agentId, displayPath),
    queryFn: () => readFile(agentId, displayPath),
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });

export const fileRevisionsOptions = (agentId: string, displayPath: string) =>
  queryOptions({
    queryKey: queryKeys.fileRevisions(agentId, displayPath),
    queryFn: () => listRevisions(agentId, displayPath),
    staleTime: 30_000,
  });

export const runtimeFilesOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.runtimeFiles(agentId),
    queryFn: () => listRuntimeFiles(agentId),
    staleTime: 15_000,
  });

export const runtimeFileOptions = (agentId: string, path: string) =>
  queryOptions({
    queryKey: queryKeys.runtimeFile(agentId, path),
    queryFn: () => readRuntimeFile(agentId, path),
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

/** The file the tab opens by default: the first existing, editable one
 * (usually SOUL.md), else the first file at all. */
export function preferredFilePath(tree: FilesTree | undefined): string | null {
  if (!tree) return null;
  const preferred =
    tree.files.find((f) => f.exists && f.editable_by_customer) ?? tree.files[0];
  return preferred?.display_path ?? null;
}

/** Newest first; the backend lists oldest first. */
export function newestFirst<T>(revisions: T[]): T[] {
  return [...revisions].reverse();
}

/** Drop a skill's files from a cached tree (the optimistic half of remove). */
export function withoutSkill(tree: FilesTree, skillDir: string): FilesTree {
  return {
    ...tree,
    files: tree.files.filter((f: FileNode) => f.skill_dir !== skillDir),
  };
}
