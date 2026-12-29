import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesExecutor, protectedZone } from "../src/executors/files";
import type { Mdfind } from "../src/executors/macTools";
import { ToolError, type ContentBlock } from "../src/access/protocol";
import type { ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

// The whole home folder or the whole disk as a shared folder: everything in
// it, less the protected zones.

let home: string;

function p(...parts: string[]): string {
  return path.join(home, ...parts);
}

function fx(roots: string[], over: Partial<ConstructorParameters<typeof FilesExecutor>[0]> = {}): FilesExecutor {
  return new FilesExecutor({ home, roots, caseInsensitive: true, trash: async () => undefined, ...over });
}

function ctx() {
  const asked: ToolApprovalRequest[] = [];
  const c: ToolContext & { asked: ToolApprovalRequest[] } = {
    agentId: "a1",
    agentName: "Azaris",
    signal: new AbortController().signal,
    approve: async (req) => {
      asked.push(req);
      return "allow";
    },
    asked,
  };
  return c;
}

async function code(pr: Promise<unknown>): Promise<string> {
  try {
    await pr;
  } catch (e) {
    if (e instanceof ToolError) return e.code;
    throw e;
  }
  return "ok";
}

function text(blocks: ContentBlock[]): string {
  const b = blocks[0]!;
  if (b.type !== "text") throw new Error("not text");
  return b.text;
}

/** The names in a local_files_list result. */
function names(listing: string): string[] {
  return listing.split("\n").map((l) => l.split("\t").at(-1)!);
}

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "azaris-broad-"));
  for (const d of ["Desktop", "Documents", "Projects/app/.git", "Library/Cookies", "Library/CloudStorage/Dropbox", "Library/Mobile Documents/com~apple~CloudDocs", ".config/gh"]) {
    mkdirSync(p(d), { recursive: true });
  }
  writeFileSync(p("Desktop", "notes.txt"), "hello");
  writeFileSync(p("Documents", "report.txt"), "quarterly");
  writeFileSync(p("Projects", "app", ".git", "config"), "[core]");
  writeFileSync(p("Library", "Cookies", "Cookies.binarycookies"), "cookies");
  writeFileSync(p("Library", "CloudStorage", "Dropbox", "plan.txt"), "plan");
  writeFileSync(p("Library", "Mobile Documents", "com~apple~CloudDocs", "doc.txt"), "doc");
  writeFileSync(p(".config", "gh", "hosts.yml"), "oauth_token: x");
  writeFileSync(p(".zsh_history"), "history");
  symlinkSync(p(".config", "gh", "hosts.yml"), p("Documents", "sneaky.yml"));
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("protectedZone", () => {
  const h = "/Users/me";
  const disks = path.join("/", "Volumes");
  it("names ~/Library (cloud drives aside), hidden entries in home, system folders and the disk's hidden top", () => {
    expect(protectedZone("/Users/me/Library/Cookies/x", h, true)).toBe("/Users/me/Library");
    expect(protectedZone("/Users/me/Library", h, true)).toBe("/Users/me/Library");
    expect(protectedZone("/Users/me/Library/CloudStorage/Dropbox/a", h, true)).toBeNull();
    expect(protectedZone("/Users/me/Library/Mobile Documents", h, true)).toBeNull();
    expect(protectedZone("/Users/me/.config/gh/hosts.yml", h, true)).toBe("/Users/me/.config");
    expect(protectedZone("/Users/me/Projects/app/.git/config", h, true)).toBeNull();
    expect(protectedZone("/Users/me", h, true)).toBeNull();
    expect(protectedZone("/System/Library", h, true)).toBe("/System");
    expect(protectedZone("/private/etc/hosts", h, true)).toBe("/private");
    expect(protectedZone("/.Spotlight-V100", h, true)).toBe("/.Spotlight-V100");
    expect(protectedZone("/Applications/Safari.app", h, true)).toBeNull();
    expect(protectedZone(`${disks}/Work/a`, h, true)).toBeNull();
  });

  it("names the same zones in other homes and in backups, and Time Machine's own folders", () => {
    const tm = `${disks}/Backup/2026-10-20-120000.previous/Macintosh HD - Data/Users/me`;
    expect(protectedZone(`${tm}/Library/Messages/chat.db`, h, true)).toBe(`${tm}/Library`);
    expect(protectedZone(`${tm}/.config/gh/hosts.yml`, h, true)).toBe(`${tm}/.config`);
    expect(protectedZone(`${tm}/Library/CloudStorage/Dropbox/a`, h, true)).toBeNull();
    expect(protectedZone(`${tm}/Documents/report.txt`, h, true)).toBeNull();
    expect(protectedZone("/Users/other/.zsh_history", h, true)).toBe("/Users/other/.zsh_history");
    expect(protectedZone("/Users/other/Library", h, true)).toBe("/Users/other/Library");
    expect(protectedZone("/users/OTHER/library/Mail/x", h, true)).toBe("/users/OTHER/library");
    expect(protectedZone("/Users/other/Documents/a", h, true)).toBeNull();
    expect(protectedZone("/Users/other", h, true)).toBeNull();
    expect(protectedZone("/System/Volumes/Data/Users/me/Library/Cookies", h, true)).toBe("/System/Volumes/Data/Users/me/Library");
    expect(protectedZone("/Users/me/Desktop/Old Mac/Users/me/.zsh_history", h, true)).toBe("/Users/me/Desktop/Old Mac/Users/me/.zsh_history");
    expect(protectedZone(`${disks}/.timemachine/ABCD/2026-10-20.backup/Data/Applications`, h, true)).toBe(`${disks}/.timemachine`);
    expect(protectedZone(`${disks}/Work/.Spotlight-V100/Store`, h, true)).toBe(`${disks}/Work/.Spotlight-V100`);
    expect(protectedZone(`${disks}/Old/Backups.backupdb/mac/2020-01-01/Macintosh HD/Applications`, h, true)).toBe(`${disks}/Old/Backups.backupdb`);
  });
});

describe("the whole home folder shared", () => {
  it('"~" opens home, less ~/Library and the hidden entries; "" still lists the roots', async () => {
    const f = fx(["~"]);
    const listed = names(await f.list({ path: "~" }));
    expect(listed).toEqual(expect.arrayContaining(["Desktop", "Documents", "Projects"]));
    for (const hidden of ["Library", ".config", ".zsh_history"]) expect(listed).not.toContain(hidden);
    expect(names(await f.list({ path: "" }))).toEqual(["~"]);
    expect(f.rootsDisplay()).toEqual(["~"]);
  });

  it("reads anything else, cloud drives under ~/Library and hidden folders deeper down included", async () => {
    const f = fx(["~"]);
    expect(text(await f.read({ path: "~/Documents/report.txt" }))).toContain("quarterly");
    expect(text(await f.read({ path: "~/Library/CloudStorage/Dropbox/plan.txt" }))).toContain("plan");
    expect(text(await f.read({ path: "~/Library/Mobile Documents/com~apple~CloudDocs/doc.txt" }))).toContain("doc");
    expect(text(await f.read({ path: "~/Projects/app/.git/config" }))).toContain("[core]");
    expect(names(await f.list({ path: "~/Library/CloudStorage" }))).toEqual(["Dropbox"]);
  });

  it("refuses the protected zones, through a symlink too", async () => {
    const f = fx(["~"]);
    for (const path_ of ["~/.config/gh/hosts.yml", "~/.zsh_history", "~/Library/Cookies/Cookies.binarycookies", "~/Documents/sneaky.yml"]) {
      expect(await code(f.read({ path: path_ })), path_).toBe("forbidden_path");
    }
    expect(await code(f.list({ path: "~/Library" }))).toBe("forbidden_path");
    expect(await code(f.write({ path: "~/.zshrc", content: "x" }, ctx()))).toBe("forbidden_path");
    expect(await code(f.mkdir({ path: "~/Library/Azaris" }, ctx()))).toBe("forbidden_path");
    expect(await code(f.trash({ path: "~/.zsh_history" }, ctx()))).toBe("forbidden_path");
    expect(await code(f.move({ from: "~/Documents/report.txt", to: "~/.config/report.txt" }, ctx()))).toBe("forbidden_path");
  });

  it('offers "always allow" in a folder inside home, never for home itself', async () => {
    const f = fx(["~"]);
    const top = ctx();
    await f.write({ path: "~/todo.txt", content: "x" }, top);
    expect(top.asked[0]!.always).toBeUndefined();
    const inner = ctx();
    await f.write({ path: "~/Documents/todo.txt", content: "x" }, inner);
    expect(inner.asked[0]!.always?.scope).toBe(realpathSync(p("Documents")));
    const moved = ctx();
    await f.move({ from: "~/todo.txt", to: "~/Documents/moved.txt" }, moved);
    expect(moved.asked[0]!.always).toBeUndefined();
  });

  it("search leaves out what the zones hide", async () => {
    const rh = realpathSync(home);
    const hits = [
      path.join(rh, "Library", "Cookies", "Cookies.binarycookies"),
      path.join(rh, ".config", "gh", "hosts.yml"),
      path.join(rh, "Documents", "report.txt"),
      path.join(rh, "Library", "CloudStorage", "Dropbox", "plan.txt"),
    ];
    const md: Mdfind = async function* (dir) {
      if (dir === rh) yield* hits;
    };
    const out = await fx(["~"], { mdfind: md }).search({ query: "x" });
    expect(out.split("\n")).toEqual(["~/Documents/report.txt", "~/Library/CloudStorage/Dropbox/plan.txt"]);
  });

  it("a folder the owner shared inside a zone stays theirs", async () => {
    expect(text(await fx(["~/.config"]).read({ path: "~/.config/gh/hosts.yml" }))).toContain("oauth_token");
  });

  it("keeps the zones of a home folder copied in (an old Mac's, a backup's)", async () => {
    const old = p("Desktop", "Old Mac", "Users", "me");
    mkdirSync(path.join(old, "Library", "Messages"), { recursive: true });
    mkdirSync(path.join(old, ".config", "gh"), { recursive: true });
    mkdirSync(path.join(old, "Documents"), { recursive: true });
    writeFileSync(path.join(old, "Library", "Messages", "chat.db"), "texts");
    writeFileSync(path.join(old, ".config", "gh", "hosts.yml"), "oauth_token: y");
    writeFileSync(path.join(old, "Documents", "old.txt"), "old report");
    const f = fx(["~"]);
    const at = "~/Desktop/Old Mac/Users/me";
    expect(names(await f.list({ path: at }))).toEqual(["Documents"]);
    expect(text(await f.read({ path: `${at}/Documents/old.txt` }))).toContain("old report");
    expect(await code(f.read({ path: `${at}/Library/Messages/chat.db` }))).toBe("forbidden_path");
    expect(await code(f.read({ path: `${at}/.config/gh/hosts.yml` }))).toBe("forbidden_path");
    expect(await code(f.write({ path: `${at}/.zshrc`, content: "x" }, ctx()))).toBe("forbidden_path");
    expect(text(await fx([`${at}/Library`]).read({ path: `${at}/Library/Messages/chat.db` }))).toContain("texts");
  });
});

describe("the whole disk shared", () => {
  it("lists the disk without macOS's folders or its hidden entries, and opens home through it", async () => {
    const f = fx(["/"]);
    const listed = names(await f.list({ path: "/" }));
    for (const hidden of ["System", "Library", "private", "usr", "bin", "sbin", "etc", "var", "tmp", "dev", "cores", "opt"]) {
      expect(listed).not.toContain(hidden);
    }
    expect(listed.filter((n) => n.startsWith("."))).toEqual([]);
    expect(await code(f.read({ path: "/etc/hosts" }))).toBe("forbidden_path");
    expect(names(await f.list({ path: "~" }))).toEqual(expect.arrayContaining(["Desktop", "Documents"]));
    expect(text(await f.read({ path: "~/Desktop/notes.txt" }))).toContain("hello");
    expect(await code(f.read({ path: "~/.config/gh/hosts.yml" }))).toBe("forbidden_path");
  });
});
