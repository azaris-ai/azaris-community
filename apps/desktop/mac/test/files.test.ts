import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  decodeText,
  expandPath,
  FilesExecutor,
  parseMaxBytes,
  READ_MAX_BYTES,
  trimPartialUtf8,
} from "../src/executors/files";
import { denyClass, isDeniedName, isInside } from "../src/access/paths";
import { ToolError } from "../src/access/protocol";

let home: string;
let fx: FilesExecutor;
let fxRead: { read(args: Record<string, unknown>): Promise<string> };
const MTIME = new Date("2026-09-01T12:00:00.000Z");

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ToolError) return e.code;
    throw e;
  }
  return "ok";
}

beforeAll(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "azaris-files-"));
  for (const d of ["Desktop", "Documents", "Downloads", ".ssh", "Private"]) mkdirSync(path.join(home, d));
  writeFileSync(path.join(home, ".ssh", "id_rsa"), "PRIVATE KEY");
  writeFileSync(path.join(home, "Private", "secret.txt"), "outside roots");
  writeFileSync(path.join(home, "Desktop", "notes.txt"), "hello\nworld\n");
  writeFileSync(path.join(home, "Desktop", ".env"), "TOKEN=x");
  writeFileSync(path.join(home, "Desktop", "server.PEM"), "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n");
  writeFileSync(path.join(home, "Desktop", "id_rsa_backup"), "key");
  writeFileSync(path.join(home, "Desktop", "image.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]));
  writeFileSync(path.join(home, "Desktop", "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9])); // "café" in latin-1
  writeFileSync(path.join(home, "Desktop", "empty.txt"), "");
  mkdirSync(path.join(home, "Desktop", "project", ".aws"), { recursive: true });
  writeFileSync(path.join(home, "Desktop", "project", ".aws", "credentials"), "aws");
  writeFileSync(path.join(home, "Desktop", "project", ".env.local"), "X=1");
  writeFileSync(path.join(home, "Desktop", "project", "readme.md"), "# hi");
  writeFileSync(path.join(home, "Documents", "report.txt"), "quarterly");
  symlinkSync(path.join(home, ".ssh"), path.join(home, "Desktop", "sshlink"));
  symlinkSync(path.join(home, "Private", "secret.txt"), path.join(home, "Desktop", "escape.txt"));
  symlinkSync(path.join(home, "Documents", "report.txt"), path.join(home, "Desktop", "report-link.txt"));
  symlinkSync(path.join(home, "Desktop", ".env"), path.join(home, "Desktop", "innocent.txt"));
  for (const f of ["notes.txt", "empty.txt", "image.png", "latin1.txt"]) utimesSync(path.join(home, "Desktop", f), MTIME, MTIME);
  fx = new FilesExecutor({ home, roots: ["~/Desktop", "~/Documents", "~/Downloads"], caseInsensitive: true });
  fxRead = { read: (args) => readText(fx, args) };
});

async function readText(f: FilesExecutor, args: Record<string, unknown>): Promise<string> {
  const blocks = await f.read(args);
  expect(blocks).toHaveLength(1);
  const b = blocks[0]!;
  if (b.type !== "text") throw new Error("expected a text block");
  return b.text;
}

afterAll(() => rmSync(home, { recursive: true, force: true }));

describe("path helpers", () => {
  it("isInside is separator-aware", () => {
    expect(isInside("/a/Desktop", "/a/Desktop", false)).toBe(true);
    expect(isInside("/a/Desktop/x", "/a/Desktop", false)).toBe(true);
    expect(isInside("/a/Desktop2/x", "/a/Desktop", false)).toBe(false);
    expect(isInside("/a/desktop/x", "/a/Desktop", false)).toBe(false);
    expect(isInside("/a/desktop/x", "/a/Desktop", true)).toBe(true);
  });

  it("denylist", () => {
    for (const n of [".ssh", ".SSH", ".gnupg", ".aws", "Keychains", "keychains", ".env", ".env.local", ".ENV", "id_rsa", "id_rsa.pub", "ID_RSA_backup", "id_ed25519"]) {
      expect(isDeniedName(n), n).toBe(true);
    }
    for (const n of ["notes.txt", "environment.txt", "env", "keys", "pem.txt", "my_id_rsa_notes", "a.pem", "Deck.key"]) {
      expect(isDeniedName(n), n).toBe(false);
    }
    // .key/.pem are decided by content (PEM vs Keynote), not by name
    expect(denyClass("a.pem")).toBe("sniff");
    expect(denyClass("B.KEY")).toBe("sniff");
  });

  it("expandPath", () => {
    expect(typeof expandPath("", "/h")).toBe("symbol");
    expect(typeof expandPath("~", "/h")).toBe("symbol");
    expect(expandPath("~/Desktop/../Desktop/a", "/h")).toBe("/h/Desktop/a");
    expect(() => expandPath("Desktop/a", "/h")).toThrow(ToolError);
    expect(() => expandPath("~root/x", "/h")).toThrow(ToolError);
    expect(() => expandPath("/h/a\0b", "/h")).toThrow(ToolError);
    expect(() => expandPath(42, "/h")).toThrow(ToolError);
  });

  it("parseMaxBytes", () => {
    expect(parseMaxBytes(undefined)).toBe(200_000);
    expect(parseMaxBytes(10)).toBe(10);
    expect(parseMaxBytes(99_000_000)).toBe(READ_MAX_BYTES);
    expect(() => parseMaxBytes(0)).toThrow(ToolError);
    expect(() => parseMaxBytes(1.5)).toThrow(ToolError);
    expect(() => parseMaxBytes("100")).toThrow(ToolError);
  });
});

describe("confinement", () => {
  it("allows files inside a root, via ~ or absolute", async () => {
    expect(await fxRead.read({ path: "~/Desktop/notes.txt" })).toBe("hello\nworld\n");
    expect(await fxRead.read({ path: path.join(home, "Documents", "report.txt") })).toBe("quarterly");
  });

  it("blocks .. traversal out of a root", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/../Private/secret.txt" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/../../../etc/passwd" }))).toBe("forbidden_path");
    expect(await code(fx.list({ path: "~/Desktop/.." }))).toBe("forbidden_path");
    expect(await code(fx.list({ path: "/" }))).toBe("forbidden_path");
  });

  it("does not leak existence outside roots", async () => {
    expect(await code(fxRead.read({ path: "~/Private/nope.txt" }))).toBe("forbidden_path");
  });

  it("blocks symlink escape out of the roots", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/escape.txt" }))).toBe("forbidden_path");
    expect(await code(fx.list({ path: "~/Desktop/sshlink" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/sshlink/id_rsa" }))).toBe("forbidden_path");
  });

  it("allows a symlink that lands in another root", async () => {
    expect(await fxRead.read({ path: "~/Desktop/report-link.txt" })).toBe("quarterly");
  });

  it("denylist applies inside roots, including via symlink", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/.env" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/server.PEM" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/id_rsa_backup" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/project/.env.local" }))).toBe("forbidden_path");
    expect(await code(fx.list({ path: "~/Desktop/project/.aws" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/project/.AWS/credentials" }))).toBe("forbidden_path");
    expect(await code(fxRead.read({ path: "~/Desktop/innocent.txt" }))).toBe("forbidden_path");
  });

  it("case variants of a root are matched case-insensitively (APFS)", async () => {
    expect(await fxRead.read({ path: "~/DESKTOP/notes.txt" })).toBe("hello\nworld\n");
    expect(await code(fxRead.read({ path: "~/desktop/../PRIVATE/secret.txt" }))).toBe("forbidden_path");
  });

  it("missing file inside a root is not_found", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/missing.txt" }))).toBe("not_found");
    expect(await code(fx.list({ path: "~/Downloads/missing" }))).toBe("not_found");
  });

  it("a case-sensitive executor does not match other-case roots", async () => {
    const cs = new FilesExecutor({ home, roots: ["~/Desktop"], caseInsensitive: false });
    expect(await code(readText(cs, { path: "~/DESKTOP/notes.txt" }))).toBe("forbidden_path");
  });
});

describe("local_files_list", () => {
  it("lists roots for '' and '~'", async () => {
    for (const p of ["", "~"]) {
      const out = (await fx.list({ path: p })).split("\n");
      expect(out.map((l) => l.split("\t")[3])).toEqual(["~/Desktop", "~/Documents", "~/Downloads"]);
      for (const l of out) expect(l).toMatch(/^dir\t-\t\d{4}-\d{2}-\d{2}T[\d:.]+Z\t~\//);
    }
  });

  it("formats entries <type>\\t<size>\\t<modified ISO>\\t<name> and hides secrets", async () => {
    const out = await fx.list({ path: "~/Desktop" });
    const lines = out.split("\n");
    const byName = new Map(lines.map((l) => [l.split("\t")[3], l]));
    expect(byName.get("notes.txt")).toBe(`file\t12\t${MTIME.toISOString()}\tnotes.txt`);
    expect(byName.get("project")).toMatch(/^dir\t-\t\S+\tproject$/);
    expect(byName.get("sshlink")).toMatch(/^link\t\d+\t\S+\tsshlink$/);
    for (const hidden of [".env", "server.PEM", "id_rsa_backup"]) expect(byName.has(hidden), hidden).toBe(false);
    for (const l of lines) expect(l.split("\t")).toHaveLength(4);
  });

  it("rejects listing a file", async () => {
    expect(await code(fx.list({ path: "~/Desktop/notes.txt" }))).toBe("invalid");
  });

  it("says so for an empty folder", async () => {
    expect(await fx.list({ path: "~/Downloads" })).toBe("(empty folder)");
  });
});

describe("local_files_read", () => {
  it("rejects binary files with mime and size", async () => {
    await expect(fxRead.read({ path: "~/Desktop/image.png" })).rejects.toMatchObject({
      code: "invalid",
      message: "binary file (image/png, 8 B) — use local_files_send_to_agent to copy it to your workspace",
    });
  });

  it("rejects invalid UTF-8 as binary", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/latin1.txt" }))).toBe("invalid");
  });

  it("rejects a folder", async () => {
    expect(await code(fxRead.read({ path: "~/Desktop/project" }))).toBe("invalid");
  });

  it("truncates at max_bytes and says so", async () => {
    const out = await fxRead.read({ path: "~/Desktop/notes.txt", max_bytes: 5 });
    expect(out).toBe("hello\n\n[Truncated: showing the first 5 of 12 bytes. Pass a larger max_bytes (up to 2000000) to read more.]");
  });

  it("empty file", async () => {
    expect(await fxRead.read({ path: "~/Desktop/empty.txt" })).toBe("(empty file)");
  });

  it("truncation inside a multi-byte char is not binary", async () => {
    writeFileSync(path.join(home, "Desktop", "emoji.txt"), "ab🙂cd");
    const out = await fxRead.read({ path: "~/Desktop/emoji.txt", max_bytes: 4 });
    expect(out.startsWith("ab\n\n[Truncated: showing the first 4 of 8 bytes")).toBe(true);
  });
});

describe("binary detection", () => {
  it("NUL in the first 8 KB → binary", () => {
    expect(decodeText(Buffer.from("abc\0def"), false)).toBeNull();
  });
  it("NUL after 8 KB is only binary if it fails UTF-8 (it doesn't)", () => {
    const b = Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0])]);
    expect(decodeText(b, false)).not.toBeNull();
  });
  it("valid UTF-8 decodes", () => {
    expect(decodeText(Buffer.from("héllo ✓"), false)).toBe("héllo ✓");
  });
  it("trimPartialUtf8 cuts only an incomplete tail", () => {
    const full = Buffer.from("a✓"); // 61 e2 9c 93
    expect(trimPartialUtf8(full)).toEqual(full);
    expect(trimPartialUtf8(full.subarray(0, 3))).toEqual(Buffer.from("a"));
    expect(trimPartialUtf8(full.subarray(0, 2))).toEqual(Buffer.from("a"));
  });
});
