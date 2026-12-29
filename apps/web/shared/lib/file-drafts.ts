import { useCallback, useSyncExternalStore } from "react";

// Text being edited in the Files tab outlives the page, so opening another
// page, file or agent never drops it. Each draft remembers the version it
// started from: a file that changed meanwhile is never overwritten.

export interface FileDraft {
  text: string;
  /** The file as it was when editing began. */
  base: string;
  sha256: string;
}
type Drafts = Readonly<Record<string, FileDraft>>;

const none: Drafts = {};
const kept = new Map<string, Drafts>();
const listeners = new Set<() => void>();

export const isEdited = (draft?: FileDraft): boolean => Boolean(draft && draft.text !== draft.base);
export const forgetDraftsForTests = () => kept.clear();

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if ([...kept.values()].some((drafts) => Object.values(drafts).some(isEdited))) e.preventDefault();
  });
}

function subscribe(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}

/** One agent's drafts by display path, and how to change one. */
export function useFileDrafts(agentId: string) {
  const read = () => kept.get(agentId) ?? none;
  const drafts = useSyncExternalStore(subscribe, read, () => none);
  const setDraft = useCallback(
    (path: string, draft?: FileDraft) => {
      const { [path]: _, ...rest } = kept.get(agentId) ?? none;
      kept.set(agentId, draft && isEdited(draft) ? { ...rest, [path]: draft } : rest);
      listeners.forEach((update) => update());
    },
    [agentId],
  );
  return [drafts, setDraft] as const;
}

/** The files with unsaved changes. */
export function unsavedPaths(drafts: Drafts): Set<string> {
  return new Set(Object.keys(drafts).filter((path) => isEdited(drafts[path])));
}
