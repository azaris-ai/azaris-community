import { droppedFolderName } from "@/lib/document-names";

export const DOCUMENT_ACCEPT = ".md,.markdown,.txt,.csv,.pdf,.docx";
// How many folders deep a document can sit. The server has the same limit.
export const MAX_FOLDER_DEPTH = 5;

export function documentFolder(name: string): string {
  return name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
}

// One upload takes up to MAX_UPLOAD_FILES documents and MAX_UPLOAD_BYTES in
// all: a folder of statements, without filling the agent's disk in one drop.
// Longer ones show how far they are, and the list is read again, every
// UPLOAD_BATCH files.
export const MAX_UPLOAD_FILES = 500;
export const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
export const UPLOAD_BATCH = 25;

export function documentUploadError(
  files: Pick<File, "name" | "size">[],
): string | null {
  if (files.length > MAX_UPLOAD_FILES)
    return `Upload up to ${MAX_UPLOAD_FILES} files at a time. No files were uploaded.`;
  for (const file of files) {
    if (!/\.(md|markdown|txt|csv|pdf|docx)$/i.test(file.name)) {
      return `${file.name} isn't supported. Choose a PDF, Word, Markdown, text, or CSV file.`;
    }
    if (file.size === 0)
      return `${file.name} is empty. Choose a file with content.`;
    if (file.size > 30 * 1024 * 1024)
      return `${file.name} is too large. Each file can be up to 30 MB.`;
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_UPLOAD_BYTES)
    return `These files come to ${Math.ceil(total / (1024 * 1024))} MB. Upload up to ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB at a time. No files were uploaded.`;
  return null;
}

/** One file and the folder it uploads into (null: the top level). */
export interface DocumentUpload {
  file: File;
  folder: string | null;
}

// Bounds the walk of a dropped folder, so a drop of a whole home folder
// stops early instead of reading it all.
const MAX_FOLDER_ENTRIES = 5000;

/**
 * What a drop that holds folders uploads into folder. Each dropped folder
 * and its subfolders become document folders under it, MAX_FOLDER_DEPTH
 * deep at most (the library's limit): anything deeper lands in the deepest.
 * Hidden files and folders (.DS_Store, .git) are left out silently; files
 * the library can't take are left out and named in skipped.
 */
export async function folderUploads(
  entries: FileSystemEntry[],
  folder: string | null,
): Promise<{ uploads: DocumentUpload[]; skipped: string[] }> {
  const uploads: DocumentUpload[] = [];
  const skipped: string[] = [];
  let seen = 0;
  const walk = async (entry: FileSystemEntry, into: string | null) => {
    if (entry.name.startsWith(".")) return;
    if (++seen > MAX_FOLDER_ENTRIES)
      throw new Error(
        `That folder holds too many files. Drop one with up to ${MAX_UPLOAD_FILES} documents.`,
      );
    if (entry.isDirectory) {
      const path = [...(into ?? "").split("/"), droppedFolderName(entry.name)]
        .filter(Boolean)
        .slice(0, MAX_FOLDER_DEPTH)
        .join("/");
      const children = await directoryEntries(entry as FileSystemDirectoryEntry);
      children.sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) await walk(child, path || null);
      return;
    }
    const file = await new Promise<File>((resolve, reject) =>
      (entry as FileSystemFileEntry).file(resolve, reject),
    );
    if (documentUploadError([file])) skipped.push(file.name);
    else uploads.push({ file, folder: into });
  };
  for (const entry of entries) await walk(entry, folder);
  return { uploads, skipped };
}

// readEntries hands a directory over in pieces (Chrome: 100 at a time) and
// signals the end with an empty one.
function directoryEntries(
  directory: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = directory.createReader();
  const all: FileSystemEntry[] = [];
  return new Promise((resolve, reject) => {
    const read = () =>
      reader.readEntries((batch) => {
        if (batch.length === 0) resolve(all);
        else {
          all.push(...batch);
          read();
        }
      }, reject);
    read();
  });
}

/** The page's note on files an upload left out, or null when none were. */
export function leftOutNote(
  skipped: string[],
  duplicates: string[],
): string | null {
  const files = (names: string[]) =>
    `${names.length} ${names.length === 1 ? "file" : "files"} (${
      names.length > 3
        ? `${names.slice(0, 3).join(", ")}, and ${names.length - 3} more`
        : names.join(", ")
    })`;
  const parts: string[] = [];
  if (skipped.length > 0)
    parts.push(
      `Skipped ${files(skipped)} that can't be added: documents can be PDF, Word, Markdown, text, or CSV, up to 30 MB each.`,
    );
  if (duplicates.length > 0)
    parts.push(
      `Skipped ${files(duplicates)} with the same name as another file in the same folder.`,
    );
  return parts.length > 0 ? parts.join(" ") : null;
}
