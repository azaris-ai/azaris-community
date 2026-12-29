import { describe, expect, it } from "vitest";
import {
  existingFolder,
  folderItems,
  initialFolderHistory,
  navigateFolder,
  nextFinderIndex,
  reconcileFolderHistory,
  stepFolderHistory,
  type DocumentFolder,
  type FinderFile,
} from "./document-finder";

const folder = (path: string): DocumentFolder => ({
  path,
  name: path.split("/").pop()!,
  count: 0,
});
const file = (
  path: string,
  status: FinderFile["status"] = "ready",
): FinderFile => ({
  id: path,
  path,
  name: path.split("/").pop()!,
  entry: { path, size: 100, viewable: true },
  status,
  shared: false,
});

describe("Finder folder navigation", () => {
  it("supports back, forward, and opening a different folder after going back", () => {
    const first = navigateFolder(initialFolderHistory, "projects");
    const second = navigateFolder(first, "projects/notes");
    const back = stepFolderHistory(second, -1);
    expect(back.paths[back.index]).toBe("projects");
    expect(stepFolderHistory(back, 1)).toEqual(second);
    expect(navigateFolder(back, "policies")).toEqual({
      paths: [null, "projects", "policies"],
      index: 2,
    });
  });

  it("does not add duplicate locations or navigate outside history", () => {
    expect(navigateFolder(initialFolderHistory, null)).toBe(
      initialFolderHistory,
    );
    expect(stepFolderHistory(initialFolderHistory, -1)).toBe(
      initialFolderHistory,
    );
    expect(stepFolderHistory(initialFolderHistory, 1)).toBe(
      initialFolderHistory,
    );
  });

  it("uses the closest existing ancestor when a folder is removed", () => {
    expect(existingFolder("projects/notes", [folder("projects")])).toBe(
      "projects",
    );
    expect(existingFolder("projects/notes", [folder("other")])).toBeNull();
    expect(existingFolder("projects", [folder("projects-archive")])).toBeNull();
  });

  it("removes dead history entries so Back cannot get stuck on a deleted folder", () => {
    const history = {
      paths: [null, "projects", "projects/notes", "projects", "other"],
      index: 3,
    };
    const next = reconcileFolderHistory(history, [
      folder("projects"),
      folder("other"),
    ]);
    expect(next).toEqual({ paths: [null, "projects", "other"], index: 1 });
    expect(stepFolderHistory(next, -1).index).toBe(0);
    expect(
      reconcileFolderHistory(next, [folder("projects"), folder("other")]),
    ).toBe(next);
  });
});

describe("Finder contents", () => {
  it("shows folders and files together, folders first, with natural name ordering", () => {
    const items = folderItems(
      [folder("z-folder"), folder("a-folder")],
      [
        file("note-10.md"),
        file("note-2.md"),
        file("pending.pdf", "processing"),
      ],
      null,
      "",
    );
    expect(items.map((item) => item.name)).toEqual([
      "a-folder",
      "z-folder",
      "note-2.md",
      "note-10.md",
      "pending.pdf",
    ]);
    expect(items[4].kind === "file" && items[4].status).toBe("processing");
  });

  it("shows only the current folder's direct children", () => {
    const folders = [folder("a"), folder("a/b"), folder("a-backup")];
    const files = [
      file("root.md"),
      file("a/note.md"),
      file("a/b/deep.md"),
      file("a-backup/other.md"),
    ];
    expect(
      folderItems(folders, files, "a", "").map((item) => item.path),
    ).toEqual(["a/b", "a/note.md"]);
    expect(
      folderItems(folders, files, "a/b", "").map((item) => item.path),
    ).toEqual(["a/b/deep.md"]);
  });

  it("filters both file and folder names without losing the current location", () => {
    expect(
      folderItems(
        [folder("a/notes")],
        [file("a/Notes.md"), file("Notes.md")],
        "a",
        " NOTE ",
      ).map((item) => item.path),
    ).toEqual(["a/notes", "a/Notes.md"]);
    expect(folderItems([], [file("notes.md")], null, "missing")).toEqual([]);
  });
});

describe("Finder keyboard selection", () => {
  it("moves by grid rows or individual list entries and stays in bounds", () => {
    expect(nextFinderIndex(1, "ArrowDown", 12, 4)).toBe(5);
    expect(nextFinderIndex(5, "ArrowUp", 12, 4)).toBe(1);
    expect(nextFinderIndex(1, "ArrowDown", 12, 1)).toBe(2);
    expect(nextFinderIndex(0, "ArrowLeft", 12, 4)).toBe(0);
    expect(nextFinderIndex(11, "ArrowRight", 12, 4)).toBe(11);
    expect(nextFinderIndex(3, "Home", 12, 4)).toBe(0);
    expect(nextFinderIndex(3, "End", 12, 4)).toBe(11);
    expect(nextFinderIndex(0, "ArrowDown", 0, 4)).toBe(-1);
  });
});
