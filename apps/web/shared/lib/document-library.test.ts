import { describe, expect, it } from "vitest";
import {
  documentUploadError,
  folderUploads,
  leftOutNote,
  type DocumentUpload,
} from "./document-library";

describe("upload validation", () => {
  it("accepts all supported file types and the maximum size", () => {
    expect(
      documentUploadError(
        [
          "report.PDF",
          "brief.docx",
          "notes.md",
          "notes.markdown",
          "notes.txt",
          "Venmo Statement - 2020-09.csv",
        ].map((name) => ({ name, size: 30 * 1024 * 1024 })),
      ),
    ).toBeNull();
  });

  it("rejects oversized uploads instead of silently dropping files", () => {
    const files = (length: number) =>
      Array.from({ length }, (_, i) => ({ name: `file-${i}.pdf`, size: 100 }));
    expect(documentUploadError(files(500))).toBeNull();
    expect(documentUploadError(files(501))).toContain(
      "No files were uploaded",
    );
    // Each file within 30 MB, but 600 MB in all: more than one drop takes.
    expect(
      documentUploadError(
        Array.from({ length: 20 }, (_, i) => ({
          name: `scan-${i}.pdf`,
          size: 30 * 1024 * 1024,
        })),
      ),
    ).toBe(
      "These files come to 600 MB. Upload up to 500 MB at a time. No files were uploaded.",
    );
  });

  it("validates every file before a batch can start", () => {
    expect(
      documentUploadError([
        { name: "valid.pdf", size: 100 },
        { name: "image.png", size: 100 },
      ]),
    ).toContain("image.png isn't supported");
    expect(documentUploadError([{ name: "empty.md", size: 0 }])).toContain(
      "empty.md is empty",
    );
    expect(
      documentUploadError([{ name: "large.pdf", size: 30 * 1024 * 1024 + 1 }]),
    ).toContain("large.pdf is too large");
  });
});

const fileEntry = (name: string, size = 100) =>
  ({
    name,
    isFile: true,
    isDirectory: false,
    file: (resolve: (file: File) => void) =>
      resolve(new File(["x".repeat(size)], name)),
  }) as unknown as FileSystemEntry;
// Hands its entries over two at a time, the way Chrome's readEntries hands
// over 100 at a time, so a reader that stops after one call misses files.
const folderEntry = (name: string, children: FileSystemEntry[]) =>
  ({
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      let at = 0;
      return {
        readEntries: (resolve: (entries: FileSystemEntry[]) => void) => {
          at += 2;
          resolve(children.slice(at - 2, at));
        },
      };
    },
  }) as unknown as FileSystemEntry;
const placed = (uploads: DocumentUpload[]) =>
  uploads.map((upload) => [upload.folder, upload.file.name]);

describe("dropped folders", () => {
  it("rebuilds the folder tree, leaving hidden files out and naming the rest it can't take", async () => {
    const { uploads, skipped } = await folderUploads(
      [
        folderEntry("Bank Statements", [
          fileEntry("Jan.pdf"),
          fileEntry(".DS_Store"),
          fileEntry("photo.jpg"),
          fileEntry("blank.md", 0),
          folderEntry("2024", [
            fileEntry("Dec.pdf"),
            folderEntry("Q4 extras", [fileEntry("note.txt")]),
          ]),
          folderEntry(".git", [fileEntry("config.md")]),
        ]),
        fileEntry("loose.md"),
      ],
      null,
    );
    expect(placed(uploads)).toEqual([
      ["bank-statements/2024", "Dec.pdf"],
      ["bank-statements/2024/q4-extras", "note.txt"],
      ["bank-statements", "Jan.pdf"],
      [null, "loose.md"],
    ]);
    expect(skipped).toEqual(["blank.md", "photo.jpg"]);
  });

  it("keeps a bank-statements tree four levels deep, CSVs included", async () => {
    const { uploads, skipped } = await folderUploads(
      [
        folderEntry("Bank Statements", [
          folderEntry("Venmo", [
            folderEntry("2020", [
              folderEntry("Original Statement CSVs", [
                fileEntry("Venmo Statement - 2020-09.csv"),
                fileEntry("Venmo Statement - 2020-12.csv"),
              ]),
            ]),
          ]),
        ]),
      ],
      null,
    );
    expect(placed(uploads)).toEqual([
      ["bank-statements/venmo/2020/original-statement-csvs", "Venmo Statement - 2020-09.csv"],
      ["bank-statements/venmo/2020/original-statement-csvs", "Venmo Statement - 2020-12.csv"],
    ]);
    expect(skipped).toEqual([]);
  });

  it("nests a folder dropped into a folder, and flattens what goes past five levels", async () => {
    const contracts = () =>
      folderEntry("Contracts", [
        fileEntry("lease.docx"),
        folderEntry("Old", [fileEntry("2019.pdf")]),
      ]);
    expect(placed((await folderUploads([contracts()], "work")).uploads)).toEqual([
      ["work/contracts", "lease.docx"],
      ["work/contracts/old", "2019.pdf"],
    ]);
    expect(
      placed((await folderUploads([contracts()], "a/b/c/d")).uploads),
    ).toEqual([
      ["a/b/c/d/contracts", "lease.docx"],
      ["a/b/c/d/contracts", "2019.pdf"],
    ]);
  });
});

describe("left-out files", () => {
  it("names the files it left out", () => {
    expect(leftOutNote([], [])).toBeNull();
    expect(
      leftOutNote(["a.jpg", "b.xlsx", "c.png", "d.heic"], ["jan.pdf"]),
    ).toBe(
      "Skipped 4 files (a.jpg, b.xlsx, c.png, and 1 more) that can't be added: documents can be PDF, Word, Markdown, text, or CSV, up to 30 MB each. Skipped 1 file (jan.pdf) with the same name as another file in the same folder.",
    );
  });
});
