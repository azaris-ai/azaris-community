"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  Eye,
  FileText,
  Folder,
  FolderOpen,
  FolderTree,
  Loader2,
  Lock,
  Pencil,
  RotateCw,
  Save,
} from "lucide-react";

import { Markdown } from "@/app/_components/markdown";
import { Skeleton, SkeletonLines, SkeletonPage } from "@/app/_components/ui/skeleton";
import { apiErrorMessage, writeRuntimeFile } from "@/lib/agent-files";
import { liveFileNote } from "@/lib/file-notes";
import { runtimeFileOptions, runtimeFilesOptions } from "@/lib/queries/files";
import { queryKeys } from "@/lib/query-keys";
import type { RuntimeFileContent, RuntimeFileEntry } from "@/lib/types";
import { cn } from "@/lib/utils";

// RuntimeFiles is a browser + editor over the LIVE filesystem on the agent's
// running machine (HERMES_HOME). Unlike the curated/versioned
// profile editor, this reflects what the agent is actually using right now —
// including files it created itself — and saves write straight back to the
// machine (no revision history). Secret files are never listed; binary or
// oversized files come back viewable=false and can't be opened.
export function RuntimeFiles({ agentId }: { agentId: string }) {
  const queryClient = useQueryClient();
  const listingQuery = useQuery(runtimeFilesOptions(agentId));
  const listing = listingQuery.data ?? null;
  const error = listingQuery.error && !listing
    ? apiErrorMessage(listingQuery.error, "Failed to list runtime files.")
    : null;
  const [chosen, setChosen] = useState<string | null>(null);
  // On a narrow page there's room for one pane: the tree until a file is picked,
  // then the file with a way back.
  const [viewerOpen, setViewerOpen] = useState(false);
  // Directory paths currently expanded in the tree. Top-level dirs start
  // collapsed so a big runtime doesn't open as a wall of files.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // A pick that vanished from the listing falls back to the first viewable
  // file; the default is derived, never stored.
  const files = useMemo(() => listing?.files ?? [], [listing]);
  const selected = useMemo(() => {
    if (chosen && files.some((f) => f.path === chosen)) return chosen;
    return files.find((f) => f.viewable)?.path ?? null;
  }, [chosen, files]);
  const setSelected = useCallback((path: string) => {
    setChosen(path);
    setViewerOpen(true);
  }, []);

  const refresh = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.runtimeFiles(agentId) });
  }, [agentId, queryClient]);

  // Keep the selected file reachable: expand every ancestor directory of the
  // selection (initial auto-select may land on a nested file).
  useEffect(() => {
    if (!selected || !selected.includes("/")) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      let dir = selected.slice(0, selected.lastIndexOf("/"));
      while (dir) {
        next.add(dir);
        const slash = dir.lastIndexOf("/");
        dir = slash === -1 ? "" : dir.slice(0, slash);
      }
      return next;
    });
  }, [selected]);

  const tree = useMemo(() => buildTree(listing?.files ?? []), [listing]);
  const selectedEntry =
    listing?.files.find((f) => f.path === selected) ?? null;

  const toggleDir = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  if (error) {
    return (
      <div className="m-6 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
        {error}
      </div>
    );
  }

  if (listing === null) {
    return <RuntimeTreeSkeleton />;
  }

  if (!listing.available) {
    return (
      <div className="m-6 rounded-lg border border-border bg-muted/20 px-3 py-2.5 text-[13px] text-muted-foreground">
        {unavailableMessage(listing.reason)}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <aside
        className={cn(
          "w-full shrink-0 @2xl:flex @2xl:w-56 @5xl:w-64 @2xl:flex-col @2xl:border-r @2xl:border-border",
          viewerOpen ? "hidden" : "flex flex-col",
        )}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {listing.root ?? "/opt/data"}
          </p>
          <button
            type="button"
            onClick={() => void refresh()}
            title="Refresh"
            aria-label="Refresh"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-input/30 text-foreground transition-colors hover:bg-muted/40"
          >
            <RotateCw className="size-3.5" />
          </button>
        </div>
        {listing.truncated && (
          <p className="flex items-start gap-1.5 px-3 pb-2 text-[11px] leading-4 text-muted-foreground">
            <AlertTriangle className="mt-0.5 size-3 shrink-0" />
            This list stops at 20,000 files, so some files aren&apos;t shown.
          </p>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-3 pt-1">
          {listing.files.length === 0 ? (
            <p className="px-2 text-[13px] text-muted-foreground">
              No files on the runtime.
            </p>
          ) : (
            <DirContents
              dir={tree}
              depth={0}
              selected={selected}
              expanded={expanded}
              onToggle={toggleDir}
              onSelect={setSelected}
            />
          )}
        </div>
      </aside>
      <main className={cn("min-w-0 flex-1 @2xl:block", viewerOpen ? "block" : "hidden")}>
        {selectedEntry ? (
          <RuntimeFileViewer
            agentId={agentId}
            entry={selectedEntry}
            key={selectedEntry.path}
            onBack={() => setViewerOpen(false)}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
            <FolderTree className="size-8 opacity-40" />
            <p className="text-[13px]">Select a file to view.</p>
          </div>
        )}
      </main>
    </div>
  );
}

function RuntimeFileViewer({
  agentId,
  entry,
  onBack,
}: {
  agentId: string;
  entry: RuntimeFileEntry;
  /** Back to the tree, on a phone. */
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const fileQuery = useQuery(runtimeFileOptions(agentId, entry.path));
  const original = fileQuery.data?.content ?? "";
  // null = untouched: the draft follows the loaded content until edited.
  const [edits, setEdits] = useState<string | null>(null);
  const draft = edits ?? original;
  const loading = fileQuery.isPending;
  const loadError = fileQuery.error && !fileQuery.data
    ? apiErrorMessage(fileQuery.error, "Failed to read file.")
    : fileQuery.data && !fileQuery.data.available
      ? unavailableMessage(fileQuery.data.reason)
      : null;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const isMarkdown = entry.path.toLowerCase().endsWith(".md");
  // Markdown opens rendered (this view is browsing-first); everything else
  // opens straight in the editor.
  const [mode, setMode] = useState<"edit" | "preview">(
    isMarkdown ? "preview" : "edit",
  );
  const note = liveFileNote(entry.path);

  const isDirty = !loading && draft !== original;

  const saveMutation = useMutation({
    mutationFn: (content: string) => writeRuntimeFile(agentId, entry.path, content),
    onSuccess: (res, content) => {
      if (!res.available) {
        setSaveError(unavailableMessage(res.reason));
        return;
      }
      queryClient.setQueryData<RuntimeFileContent>(
        queryKeys.runtimeFile(agentId, entry.path),
        (prev) => ({ ...(prev ?? res), available: true, path: entry.path, content }),
      );
      setEdits(null);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2000);
    },
    onError: (err) => setSaveError(apiErrorMessage(err, "Save failed.")),
  });
  const saving = saveMutation.isPending;

  function save() {
    if (saving || !isDirty) return;
    setSaveError(null);
    saveMutation.mutate(draft);
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to runtime files"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground @2xl:hidden"
          >
            <ArrowLeft className="size-3.5" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-[14px] font-medium text-foreground">
              {leaf(entry.path)}
            </p>
            <p className="truncate font-mono text-[11px] text-muted-foreground">
              {entry.path} · {formatBytes(entry.size)}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {isMarkdown && (
            <div className="flex items-center rounded-lg border border-border bg-input/30 p-0.5">
              <ModeButton
                active={mode === "preview"}
                onClick={() => setMode("preview")}
                icon={<Eye className="size-3.5" />}
                label="Preview"
              />
              <ModeButton
                active={mode === "edit"}
                onClick={() => setMode("edit")}
                icon={<Pencil className="size-3.5" />}
                label="Edit"
              />
            </div>
          )}
          <span className="rounded-md border border-border bg-input/30 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
            Live
          </span>
        </div>
      </div>

      {note && (
        <div className="flex items-start gap-1.5 border-b border-amber-500/20 bg-amber-500/[0.06] px-4 py-2 text-[12px] text-amber-300/90">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">{note}</span>
        </div>
      )}

      {loading ? (
        <SkeletonLines count={12} label="Reading file" className="p-4" />
      ) : loadError ? (
        <div className="m-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
          {loadError}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col p-4">
          {mode === "preview" && isMarkdown ? (
            <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border/80 bg-muted/10 p-4">
              <Markdown>{draft || "_(empty)_"}</Markdown>
            </div>
          ) : (
            <textarea
              value={draft}
              onChange={(e) => setEdits(e.target.value)}
              readOnly={saving}
              aria-label={entry.path}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-xl border border-border bg-background p-4 font-mono text-[13px] leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground/40 focus:border-primary/40"
            />
          )}

          <div className="mt-3 flex items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={saving || !isDirty}
              className="flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-semibold text-primary-foreground transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              Save
            </button>
            {savedFlash && (
              <span className="flex items-center gap-1 text-[12px] text-emerald-400">
                <Check className="size-3.5" /> Saved to the machine
              </span>
            )}
            {isDirty && !savedFlash && (
              <span className="text-[12px] text-muted-foreground">
                Unsaved changes
              </span>
            )}
            {saveError && (
              <span className="text-[12px] text-red-400">{saveError}</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors",
        active
          ? "bg-card text-foreground shadow-sm"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

// TreeDir is one directory level of the listing, built from the walker's flat
// path list. The root has path "".
interface TreeDir {
  name: string;
  path: string;
  dirs: TreeDir[];
  files: RuntimeFileEntry[];
}

function buildTree(files: RuntimeFileEntry[]): TreeDir {
  const root: TreeDir = { name: "", path: "", dirs: [], files: [] };
  const byPath = new Map<string, TreeDir>([["", root]]);
  const ensureDir = (path: string): TreeDir => {
    const existing = byPath.get(path);
    if (existing) return existing;
    const slash = path.lastIndexOf("/");
    const parent = ensureDir(slash === -1 ? "" : path.slice(0, slash));
    const dir: TreeDir = {
      name: path.slice(slash + 1),
      path,
      dirs: [],
      files: [],
    };
    parent.dirs.push(dir);
    byPath.set(path, dir);
    return dir;
  };
  for (const f of files) {
    const slash = f.path.lastIndexOf("/");
    ensureDir(slash === -1 ? "" : f.path.slice(0, slash)).files.push(f);
  }
  const sortDir = (dir: TreeDir) => {
    dir.dirs.sort((a, b) => a.name.localeCompare(b.name));
    dir.files.sort((a, b) => a.path.localeCompare(b.path));
    dir.dirs.forEach(sortDir);
  };
  sortDir(root);
  return root;
}

// DirContents renders one directory level: subfolders first (collapsible),
// then files, indented by depth like a regular file explorer.
function DirContents({
  dir,
  depth,
  selected,
  expanded,
  onToggle,
  onSelect,
}: {
  dir: TreeDir;
  depth: number;
  selected: string | null;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
}) {
  const indent = { paddingLeft: `${8 + depth * 14}px` };
  return (
    <ul className="space-y-0.5">
      {dir.dirs.map((sub) => {
        const open = expanded.has(sub.path);
        return (
          <li key={sub.path}>
            <button
              type="button"
              onClick={() => onToggle(sub.path)}
              title={sub.path}
              style={indent}
              className="flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
            >
              <ChevronRight
                className={cn(
                  "size-3 shrink-0 text-muted-foreground/50 transition-transform",
                  open && "rotate-90",
                )}
              />
              {open ? (
                <FolderOpen className="size-3.5 shrink-0 text-muted-foreground/70" />
              ) : (
                <Folder className="size-3.5 shrink-0 text-muted-foreground/70" />
              )}
              <span className="flex-1 truncate text-[13px]">{sub.name}</span>
            </button>
            {open && (
              <DirContents
                dir={sub}
                depth={depth + 1}
                selected={selected}
                expanded={expanded}
                onToggle={onToggle}
                onSelect={onSelect}
              />
            )}
          </li>
        );
      })}
      {dir.files.map((f) => (
        <li key={f.path}>
          <button
            type="button"
            disabled={!f.viewable}
            onClick={() => f.viewable && onSelect(f.path)}
            title={`${f.path} · ${formatBytes(f.size)}`}
            style={indent}
            className={cn(
              "flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left transition-colors",
              f.path === selected
                ? "bg-primary/10 text-foreground"
                : f.viewable
                  ? "text-muted-foreground hover:bg-muted/40 hover:text-foreground"
                  : "cursor-default text-muted-foreground/40",
            )}
          >
            {/* spacer aligns file names with folder names past the chevron */}
            <span className="size-3 shrink-0" />
            <FileText className="size-3.5 shrink-0 opacity-70" />
            <span className="flex-1 truncate text-[13px]">{leaf(f.path)}</span>
            {!f.viewable && (
              <Lock className="size-3 shrink-0 text-muted-foreground/40" />
            )}
          </button>
        </li>
      ))}
    </ul>
  );
}

function leaf(path: string): string {
  const parts = path.split("/");
  return parts[parts.length - 1] || path;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function unavailableMessage(reason?: string): string {
  switch (reason) {
    case "not_running":
      return "Start the runtime to view its live files.";
    case "not_provisioned":
      return "This agent has no runtime yet — start it to provision one.";
    default:
      return "Live runtime files are unavailable right now.";
  }
}

/** The first read's stand-in: the root line, then a tree of three folders
 * and four files in the tree's own layout, greyed out while the machine
 * answers (it may be waking, which is what takes the time). */
const TREE_ROWS = [64, 96, 48, 112, 80, 72, 128];

export function RuntimeTreeSkeleton() {
  return (
    <SkeletonPage label="Reading runtime" className="flex min-h-0 flex-1">
      <aside className="flex w-full shrink-0 flex-col @2xl:w-56 @5xl:w-64 @2xl:border-r @2xl:border-border">
        <div className="flex items-center justify-between gap-2 px-3 py-2.5">
          <Skeleton className="h-2.5 w-24" />
          <Skeleton className="size-7 rounded-lg" />
        </div>
        <ul className="space-y-0.5 p-3 pt-1">
          {TREE_ROWS.map((width, i) => (
            <li key={i} className="flex items-center gap-1.5 py-1.5 pr-2">
              {i < 3 ? (
                <Skeleton className="size-3 rounded-sm" />
              ) : (
                <span className="size-3 shrink-0" />
              )}
              <Skeleton className="size-3.5 rounded-sm" />
              <Skeleton className="h-3" style={{ width }} />
            </li>
          ))}
        </ul>
      </aside>
      <main className="hidden min-w-0 flex-1 @2xl:block" />
    </SkeletonPage>
  );
}
