"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  Check,
  EyeOff,
  History,
  Loader2,
  Lock,
  Pencil,
  RotateCcw,
  Save,
  X,
} from "lucide-react";

import { Markdown } from "@/app/_components/markdown";
import { SkeletonLines } from "@/app/_components/ui/skeleton";
import { useRestartToast } from "@/app/_hooks/use-restart-toast";
import { SafetyNotice, useSafetyCheck } from "@/app/_components/safety-notice";
import { isEdited, useFileDrafts } from "@/lib/file-drafts";
import { safetyCheckedFile } from "@/lib/file-notes";
import { apiErrorMessage, revertFile, writeFile } from "@/lib/agent-files";
import {
  fileContentOptions,
  fileRevisionsOptions,
  newestFirst,
} from "@/lib/queries/files";
import { queryKeys } from "@/lib/query-keys";
import type { FileNode } from "@/lib/types";
import { cn } from "@/lib/utils";
import { SourceBadge, formatWhen, managedBlockNote } from "./shared";

// FileEditor opens one profile file READING first: Markdown renders as the
// agent would read it, and Edit swaps in the text box. Save writes (with
// optimistic concurrency via the sha256 the edit began from) and drops back
// to the rendered view; Cancel discards. An unsaved edit is kept when the
// file or the page is left (lib/file-drafts.ts). Keyed on the file.
// Non-Markdown files open straight in the text box. Read-only files (system
// config, generated integrations) render with a lock and no Edit. The revision
// history sits in a side panel with one-click restore; unless the page is wide
// it rises as a bottom sheet instead, since a side panel leaves the editor
// under 200 px.
export function FileEditor({
  agentId,
  node,
  onSaved,
  toolbar,
  onBack,
}: {
  agentId: string;
  node: FileNode;
  onSaved: () => void;
  /** Rendered under the header: the skill's origin and actions. */
  toolbar?: React.ReactNode;
  /** Narrow screens: return to the section list. */
  onBack?: () => void;
}) {
  const displayPath = node.display_path;
  const editable = node.editable_by_customer;
  const isMarkdown = displayPath.toLowerCase().endsWith(".md");
  const queryClient = useQueryClient();
  // The file comes from the query cache: opening one that was hovered or
  // opened before paints at once and revalidates behind the text.
  const file = useQuery(fileContentOptions(agentId, displayPath));
  const original = file.data?.content ?? "";
  const managedNote = file.data?.managed === false ? null : managedBlockNote(displayPath);
  // No draft = untouched: the text follows the loaded content until the user
  // types, so a background refetch never fights an edit in progress.
  const [drafts, setDrafts] = useFileDrafts(agentId);
  const edits = drafts[displayPath];
  const setDraft = (text: string) =>
    setDrafts(displayPath, { ...(edits ?? { base: original, sha256: file.data?.sha256 ?? "" }), text });
  const draft = edits?.text ?? original;
  const loading = file.isPending;
  const loadError = file.error && !file.data
    ? apiErrorMessage(file.error, "Failed to open file.")
    : null;
  const [error, setError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [mode, setMode] = useState<"read" | "edit">(
    isMarkdown && !edits ? "read" : "edit",
  );
  const [showHistory, setShowHistory] = useState(false);
  const restartToast = useRestartToast(agentId);
  // A save (or a paste) of a line the safety check flags says what that does
  // to the agent first (safety-notice.tsx).
  const safety = useSafetyCheck(agentId, safetyCheckedFile(displayPath));

  const isDirty = !loading && editable && isEdited(edits);

  function cancel() {
    setDrafts(displayPath);
    setError(null);
    safety.reset();
    if (isMarkdown) setMode("read");
  }

  const saveMutation = useMutation({
    mutationFn: (content: string) =>
      writeFile(agentId, {
        path: displayPath,
        content,
        baseSha256: edits?.sha256 ?? file.data?.sha256 ?? "",
      }),
    onSuccess: (res) => {
      queryClient.setQueryData(queryKeys.fileContent(agentId, displayPath), res.file);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.fileRevisions(agentId, displayPath),
      });
      setDrafts(displayPath);
      safety.reset();
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2000);
      if (isMarkdown) setMode("read");
      onSaved();
      restartToast(`Saved ${displayPath}`);
    },
    onError: (err) => {
      setError(apiErrorMessage(err, "Save failed."));
      // It may have changed since; Cancel then shows what is there now.
      void file.refetch();
    },
  });
  const saving = saveMutation.isPending || safety.checking;

  async function save() {
    if (saving || !editable || !isDirty) return;
    setError(null);
    if (await safety.check(draft)) saveMutation.mutate(draft);
  }

  return (
    <div className="relative isolate flex h-full flex-col overflow-hidden">
      <Header
        node={node}
        editable={editable}
        editing={mode === "edit"}
        canLeaveEdit={isMarkdown}
        isDirty={isDirty}
        saving={saving}
        savedFlash={savedFlash}
        onEdit={() => setMode("edit")}
        onCancel={cancel}
        onSave={() => void save()}
        showHistory={showHistory}
        onToggleHistory={() => setShowHistory((v) => !v)}
        onBack={onBack}
      />
      {toolbar}
      {managedNote && (
        <div className="flex items-start gap-1.5 border-b border-border px-4 py-2 text-[12px] text-muted-foreground">
          <EyeOff className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">{managedNote}</span>
        </div>
      )}

      {loading ? (
        <SkeletonLines count={12} label="Opening file" className="p-4" />
      ) : loadError ? (
        <div className="m-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
          {loadError}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 flex-1 flex-col p-4">
            {mode === "read" ? (
              <div className="min-h-0 flex-1 overflow-auto rounded-xl border border-border/80 bg-muted/10 px-6 py-5">
                {isMarkdown ? (
                  <Markdown>{draft || "_(empty)_"}</Markdown>
                ) : (
                  <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed text-foreground">
                    {draft}
                  </pre>
                )}
              </div>
            ) : (
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onPaste={(e) => safety.onPaste(e.clipboardData.getData("text"))}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
                    e.preventDefault();
                    void save();
                  }
                }}
                readOnly={!editable || saveMutation.isPending}
                aria-label={displayPath}
                autoFocus={editable}
                spellCheck={false}
                className={cn(
                  "min-h-0 flex-1 resize-none rounded-xl border border-border bg-background p-4 font-mono text-[13px] leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground/40 focus:border-primary/40",
                  !editable && "cursor-default text-muted-foreground",
                )}
              />
            )}
            {safety.pasted && !safety.pending && (
              <SafetyNotice warning={safety.pasted} lead="The text you pasted" onDismiss={safety.dismissPasted} />
            )}
            {safety.pending && safety.pending.text === draft && (
              <SafetyNotice
                warning={safety.pending.warning}
                lead="This file"
                onSave={() => {
                  const content = safety.pending!.text;
                  safety.dismissPending();
                  saveMutation.mutate(content);
                }}
                onDismiss={safety.dismissPending}
              />
            )}
            {error && <p role="alert" className="mt-2 text-[12px] text-red-400">{error}</p>}
          </div>

          {showHistory && (
            <>
              {/* The sheet dims what's behind it; a tap there closes it. */}
              <div
                aria-hidden
                onClick={() => setShowHistory(false)}
                className="absolute inset-0 z-40 bg-black/60 animate-fade-in @5xl:hidden"
              />
              <RevisionPanel
                agentId={agentId}
                displayPath={displayPath}
                editable={editable}
                onClose={() => setShowHistory(false)}
                onReverted={() => {
                  cancel();
                  onSaved();
                  restartToast(`Reverted ${displayPath}`);
                }}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Header({
  node,
  editable,
  editing,
  canLeaveEdit,
  isDirty,
  saving,
  savedFlash,
  onEdit,
  onCancel,
  onSave,
  showHistory,
  onToggleHistory,
  onBack,
}: {
  node: FileNode;
  editable: boolean;
  editing: boolean;
  /** Markdown can return to the rendered view; other files stay in the box. */
  canLeaveEdit: boolean;
  isDirty: boolean;
  saving: boolean;
  savedFlash: boolean;
  onEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
  showHistory: boolean;
  onToggleHistory: () => void;
  onBack?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border px-4 py-3">
      <div className="flex min-w-0 flex-1 basis-40 items-center gap-2">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to files"
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground @2xl:hidden"
          >
            <ArrowLeft className="size-3.5" />
          </button>
        )}
        <div className="min-w-0">
          <p className="truncate text-[14px] font-medium text-foreground">
            {node.display_path}
          </p>
          <p className="truncate font-mono text-[11px] text-muted-foreground">
            {node.runtime_path}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {savedFlash && (
          <span className="mr-1 flex items-center gap-1 text-[12px] text-emerald-400">
            <Check className="size-3.5" /> Saved
          </span>
        )}
        {!editable ? (
          <span className="mr-1 flex items-center gap-1.5 text-[12px] text-muted-foreground">
            <Lock className="size-3.5" />
            Read-only
          </span>
        ) : editing ? (
          <>
            {isDirty && !savedFlash && (
              <span className="mr-1 text-[12px] text-muted-foreground">
                Unsaved changes
              </span>
            )}
            {(canLeaveEdit || isDirty) && (
              <HeaderButton onClick={onCancel} disabled={saving}>
                Cancel
              </HeaderButton>
            )}
            <button
              type="button"
              onClick={onSave}
              disabled={saving || !isDirty}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[12px] font-semibold text-primary-foreground transition-all hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Save className="size-3.5" />
              )}
              Save
            </button>
          </>
        ) : (
          <HeaderButton onClick={onEdit}>
            <Pencil className="size-3.5" />
            Edit
          </HeaderButton>
        )}
        <HeaderButton onClick={onToggleHistory} active={showHistory}>
          <History className="size-3.5" />
          History
        </HeaderButton>
      </div>
    </div>
  );
}

function HeaderButton({
  onClick,
  active,
  disabled,
  children,
}: {
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors disabled:opacity-50",
        active
          ? "border-primary/40 bg-primary/10 text-primary"
          : "border-border bg-input/30 text-foreground hover:bg-muted/40",
      )}
    >
      {children}
    </button>
  );
}

function RevisionPanel({
  agentId,
  displayPath,
  editable,
  onClose,
  onReverted,
}: {
  agentId: string;
  displayPath: string;
  editable: boolean;
  /** Closes the sheet (the side panel closes from the header). */
  onClose: () => void;
  onReverted: () => void;
}) {
  const queryClient = useQueryClient();
  const revisionsQuery = useQuery({
    ...fileRevisionsOptions(agentId, displayPath),
    // Backend returns oldest-first; show newest-first.
    select: newestFirst,
  });
  const revisions = revisionsQuery.data ?? null;
  const [error, setError] = useState<string | null>(null);
  const loadError = revisionsQuery.error
    ? apiErrorMessage(revisionsQuery.error, "Failed to load history.")
    : null;

  const revertMutation = useMutation({
    mutationFn: (id: string) => revertFile(agentId, { path: displayPath, revisionId: id }),
    onSuccess: async (res) => {
      queryClient.setQueryData(queryKeys.fileContent(agentId, displayPath), res.file);
      await queryClient.invalidateQueries({
        queryKey: queryKeys.fileRevisions(agentId, displayPath),
      });
      onReverted();
    },
    onError: (err) => setError(apiErrorMessage(err, "Revert failed.")),
  });
  const revertingId = revertMutation.isPending ? revertMutation.variables : null;

  function revert(id: string) {
    if (revertingId) return;
    setError(null);
    revertMutation.mutate(id);
  }

  return (
    // One panel, two shapes: the side column beside the editor on a wide page,
    // a bottom sheet over it on any other.
    <div
      role="region"
      aria-label="History"
      className={cn(
        "absolute inset-x-0 bottom-0 z-50 flex max-h-[70%] flex-col rounded-t-2xl border border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-xl animate-fade-in-up",
        "@5xl:static @5xl:z-auto @5xl:max-h-none @5xl:w-72 @5xl:shrink-0 @5xl:animate-none @5xl:rounded-none @5xl:border-0 @5xl:border-l @5xl:bg-transparent @5xl:pb-0 @5xl:shadow-none",
      )}
    >
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <p className="text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground/70">
          History
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close history"
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:text-foreground @5xl:hidden"
        >
          <X className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        {revisions === null && !loadError ? (
          <SkeletonLines count={3} label="Loading history" className="px-2 py-3" />
        ) : (revisions ?? []).length === 0 ? (
          <p className="px-2 py-3 text-[12px] text-muted-foreground">
            No revisions yet.
          </p>
        ) : (
          <ul className="space-y-1.5">
            {(revisions ?? []).map((rev, idx) => (
              <li
                key={rev.id}
                className="rounded-lg border border-border/70 bg-card/40 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <SourceBadge source={rev.source} />
                  {idx === 0 && (
                    <span className="text-[10px] font-medium uppercase tracking-wide text-emerald-400/80">
                      Current
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-[12px] text-foreground">
                  {rev.change_summary || "(no summary)"}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {formatWhen(rev.created_at)}
                </p>
                {editable && idx !== 0 && (
                  <button
                    type="button"
                    onClick={() => revert(rev.id)}
                    disabled={revertingId !== null}
                    className="mt-2 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-input/30 px-2 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
                  >
                    {revertingId === rev.id ? (
                      <Loader2 className="size-3 animate-spin" />
                    ) : (
                      <RotateCcw className="size-3" />
                    )}
                    Restore this
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {(error ?? loadError) && (
          <p className="px-2 py-2 text-[12px] text-red-400">{error ?? loadError}</p>
        )}
      </div>
    </div>
  );
}
