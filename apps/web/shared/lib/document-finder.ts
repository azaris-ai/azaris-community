import { documentFolder } from "./document-library";

export type DocumentFolder = {
  path: string;
  name: string;
  /** The documents in it, nested folders included. */
  count: number;
};
export type FinderFile = {
  id: string;
  path: string;
  name: string;
  /** viewable: its text can be shown without an original. */
  entry: { path: string; size: number; viewable: boolean };
  status: "ready" | "processing" | "failed" | "stalled";
  shared: boolean;
  /** Not all of its text could be read for the agent. */
  partial?: boolean;
  /** The name of the untouched upload behind it, when there is one. */
  original?: string;
  /** A same-origin address that saves the original under its own name. */
  download?: string;
};
export type FinderItem =
  | ({ kind: "folder"; id: string } & DocumentFolder)
  | ({ kind: "file" } & FinderFile);

export function canOpenReferenceFile(file: FinderFile): boolean {
  return Boolean(file.original) || file.entry.viewable;
}

export type FolderHistory = { paths: (string | null)[]; index: number };
export const initialFolderHistory: FolderHistory = { paths: [null], index: 0 };

export function navigateFolder(
  history: FolderHistory,
  folder: string | null,
): FolderHistory {
  if (history.paths[history.index] === folder) return history;
  const paths = [...history.paths.slice(0, history.index + 1), folder];
  return { paths, index: paths.length - 1 };
}

export function stepFolderHistory(
  history: FolderHistory,
  direction: -1 | 1,
): FolderHistory {
  const index = Math.max(
    0,
    Math.min(history.paths.length - 1, history.index + direction),
  );
  return index === history.index ? history : { ...history, index };
}

// Deleting a folder can invalidate several history entries. Keep navigation
// usable by landing on the closest surviving parent instead of a dead path.
export function existingFolder(
  folder: string | null,
  folders: DocumentFolder[],
): string | null {
  const paths = new Set(folders.map((entry) => entry.path));
  while (folder && !paths.has(folder)) folder = documentFolder(folder) || null;
  return folder;
}

export function reconcileFolderHistory(
  history: FolderHistory,
  folders: DocumentFolder[],
): FolderHistory {
  const paths: (string | null)[] = [];
  let index = 0;
  history.paths.forEach((path, i) => {
    const next = existingFolder(path, folders);
    if (paths.length === 0 || paths[paths.length - 1] !== next)
      paths.push(next);
    if (i <= history.index) index = paths.length - 1;
  });
  return index === history.index &&
    paths.length === history.paths.length &&
    paths.every((path, i) => path === history.paths[i])
    ? history
    : { paths, index };
}

export function folderItems(
  folders: DocumentFolder[],
  files: FinderFile[],
  current: string | null,
  query: string,
): FinderItem[] {
  const items: FinderItem[] = [
    ...folders.map((folder) => ({
      ...folder,
      kind: "folder" as const,
      id: `folder:${folder.path}`,
    })),
    ...files.map((file) => ({ ...file, kind: "file" as const })),
  ];
  const search = query.trim().toLocaleLowerCase();
  return items
    .filter(
      (item) =>
        documentFolder(item.path) === (current ?? "") &&
        item.name.toLocaleLowerCase().includes(search),
    )
    .sort((a, b) =>
      a.kind !== b.kind
        ? a.kind === "folder"
          ? -1
          : 1
        : a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
}

export function nextFinderIndex(
  index: number,
  key: string,
  count: number,
  columns: number,
): number {
  if (count === 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step =
    key === "ArrowDown"
      ? columns
      : key === "ArrowUp"
        ? -columns
        : key === "ArrowLeft"
          ? -1
          : key === "ArrowRight"
            ? 1
            : 0;
  return Math.max(0, Math.min(count - 1, index + step));
}
