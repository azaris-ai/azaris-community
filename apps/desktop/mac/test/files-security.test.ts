// Ways around the file tools' protections: names that aren't what they look
// like, files swapped while the owner decides, and moves that uncover what
// their place protects.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { denyClass, foldName } from "../src/access/paths";
import { FilesExecutor } from "../src/executors/files";
import { createHelperRunner, exclusiveRename } from "../src/executors/helper";
import { textutil } from "../src/executors/macTools";
import { ToolError } from "../src/access/protocol";
import { HELPER } from "./repo";
import type { ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

const mac = process.platform === "darwin";
const helperBin = HELPER;

let home: string;
let trashed: string[];
beforeEach(() => {
  home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "azaris-fs-")));
  trashed = [];
  for (const d of ["Desktop", "Documents"]) mkdirSync(p(d));
  writeFileSync(p("Desktop", "notes.txt"), "hello");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function p(...parts: string[]): string {
  return path.join(home, ...parts);
}

function fx(over: Partial<ConstructorParameters<typeof FilesExecutor>[0]> = {}): FilesExecutor {
  return new FilesExecutor({ home, roots: ["~/Desktop", "~/Documents"], caseInsensitive: true, trash: async (abs) => void trashed.push(abs), ...over });
}

/** An owner who allows, after `meanwhile` happened. */
function ctx(meanwhile: () => void = () => undefined): ToolContext & { asked: ToolApprovalRequest[] } {
  const asked: ToolApprovalRequest[] = [];
  return {
    agentId: "a1",
    agentName: "Azaris",
    signal: new AbortController().signal,
    approve: async (req) => {
      asked.push(req);
      meanwhile();
      return "allow";
    },
    asked,
  };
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

describe("names as the disk compares them", () => {
  it("folds case, accents' form and the long s", () => {
    expect(foldName("id_rſa")).toBe("id_rsa");
    expect(foldName("Café")).toBe(foldName("café"));
    expect(foldName("ı")).not.toBe(foldName("i"));
    expect(denyClass(".ſsh")).toBe("deny");
    expect(denyClass("id_rſa")).toBe("deny");
    expect(denyClass(".AWS")).toBe("deny");
  });

  it.runIf(mac)("refuses a secret by another spelling of its name", async () => {
    mkdirSync(p("Desktop", ".ssh"));
    writeFileSync(p("Desktop", ".ssh", "id_rsa"), "key");
    const c = ctx();
    expect(await code(fx().read({ path: "~/Desktop/.ſsh/id_rsa" }))).toBe("forbidden_path");
    expect(await code(fx().move({ from: "~/Desktop/.ſsh", to: "~/Desktop/plain" }, c))).toBe("forbidden_path");
    expect(await code(fx().trash({ path: "~/Desktop/.ſsh" }, c))).toBe("forbidden_path");
    expect(await code(fx().write({ path: "~/Desktop/.ſsh/config", content: "x" }, c))).toBe("forbidden_path");
    expect(c.asked).toHaveLength(0);
  });
});

describe("what was approved is what's done", () => {
  it("won't trash something else that took the file's place", async () => {
    const swap = () => {
      renameSync(p("Desktop", "notes.txt"), p("Desktop", "old.txt"));
      writeFileSync(p("Desktop", "notes.txt"), "the only copy of something else");
    };
    await expect(fx().trash({ path: "~/Desktop/notes.txt" }, ctx(swap))).rejects.toThrow(/changed while the owner was being asked/);
    expect(trashed).toEqual([]);
  });

  it("won't trash through a folder swapped for a link", async () => {
    mkdirSync(p("Desktop", "a"));
    writeFileSync(p("Desktop", "a", "x.txt"), "junk");
    writeFileSync(p("Documents", "x.txt"), "keep");
    const swap = () => {
      renameSync(p("Desktop", "a"), p("Desktop", "b"));
      symlinkSync(p("Documents"), p("Desktop", "a"));
    };
    expect(await code(fx().trash({ path: "~/Desktop/a/x.txt" }, ctx(swap)))).toBe("invalid");
    expect(trashed).toEqual([]);
  });

  it("won't write where a folder was swapped, or over a file that turned up", async () => {
    mkdirSync(p("Desktop", "a"));
    const swap = () => {
      renameSync(p("Desktop", "a"), p("Desktop", "b"));
      symlinkSync(p("Documents"), p("Desktop", "a"));
    };
    expect(await code(fx().write({ path: "~/Desktop/a/x.txt", content: "x" }, ctx(swap)))).toBe("invalid");
    expect(readdirSync(p("Documents"))).toEqual([]);
    expect(await code(fx().write({ path: "~/Desktop/new.txt", content: "x" }, ctx(() => writeFileSync(p("Desktop", "new.txt"), "theirs"))))).toBe("invalid");
    expect(readFileSync(p("Desktop", "new.txt"), "utf8")).toBe("theirs");
  });

  it("won't move over a file that turned up", async () => {
    const swap = () => writeFileSync(p("Documents", "notes.txt"), "theirs");
    expect(await code(fx().move({ from: "~/Desktop/notes.txt", to: "~/Documents/notes.txt" }, ctx(swap)))).toBe("invalid");
    expect(readFileSync(p("Documents", "notes.txt"), "utf8")).toBe("theirs");
    // Even at the last moment, when the rename itself refuses.
    const late = fx({
      renameExclusive: async () => {
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      },
    });
    rmSync(p("Documents", "notes.txt"));
    expect(await code(late.move({ from: "~/Desktop/notes.txt", to: "~/Documents/notes.txt" }, ctx()))).toBe("invalid");
    expect(existsSync(p("Desktop", "notes.txt"))).toBe(true);
  });

  it.runIf(mac && existsSync(helperBin))("the helper's rename never replaces", async () => {
    const rename = exclusiveRename(createHelperRunner(helperBin));
    writeFileSync(p("Documents", "notes.txt"), "theirs");
    await expect(rename(p("Desktop", "notes.txt"), p("Documents", "notes.txt"))).rejects.toMatchObject({ code: "EEXIST" });
    expect(readFileSync(p("Documents", "notes.txt"), "utf8")).toBe("theirs");
    await rename(p("Desktop", "notes.txt"), p("Documents", "new.txt"));
    expect(readFileSync(p("Documents", "new.txt"), "utf8")).toBe("hello");
    await expect(rename(p("Desktop", "missing"), p("Documents", "x"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("moves that would uncover protected files", () => {
  beforeEach(() => {
    mkdirSync(p("Desktop", "Backup", "Users", "ann", "Library", "Cookies"), { recursive: true });
    writeFileSync(p("Desktop", "Backup", "Users", "ann", "Library", "Cookies", "c"), "session");
    writeFileSync(p("Desktop", "Backup", "Users", "ann", ".zsh_history"), "x");
  });

  it("keeps a copied home folder, or its Users folder, where its Library is protected", async () => {
    expect(await code(fx().read({ path: "~/Desktop/Backup/Users/ann/Library/Cookies/c" }))).toBe("forbidden_path");
    const c = ctx();
    expect(await code(fx().move({ from: "~/Desktop/Backup/Users/ann", to: "~/Desktop/plain" }, c))).toBe("forbidden_path");
    expect(await code(fx().move({ from: "~/Desktop/Backup/Users", to: "~/Desktop/People" }, c))).toBe("forbidden_path");
    expect(c.asked).toHaveLength(0);
    expect(await code(fx().read({ path: "~/Desktop/plain/Library/Cookies/c" }))).not.toBe("ok");
  });

  it("still moves an ordinary folder that happens to sit in one called Users", async () => {
    mkdirSync(p("Desktop", "Users", "personas"), { recursive: true });
    writeFileSync(p("Desktop", "Users", "personas", ".DS_Store"), "");
    expect(await code(fx().move({ from: "~/Desktop/Users/personas", to: "~/Desktop/personas" }, ctx()))).toBe("ok");
  });
});

describe("files from an agent", () => {
  const quarantineOf = (f: string) => execFileSync("/usr/bin/xattr", ["-p", "com.apple.quarantine", f], { encoding: "utf8" }).trim();

  it.runIf(mac)("carry the mark that makes macOS check them, new and replaced alike", async () => {
    await fx().write({ path: "~/Desktop/run.command", content: "#!/bin/sh\necho hi\n" }, ctx());
    expect(quarantineOf(p("Desktop", "run.command"))).toMatch(/^0081;[0-9a-f]+;Azaris;/);
    await fx().write({ path: "~/Desktop/notes.txt", content: "new", overwrite: true }, ctx());
    expect(quarantineOf(p("Desktop", "notes.txt"))).toMatch(/^0081;/);
  });

  it("are still saved on a disk that can't hold the mark", async () => {
    const f = fx({
      quarantine: async () => {
        throw new Error("not supported");
      },
    });
    expect(await code(f.write({ path: "~/Desktop/a.txt", content: "x" }, ctx()))).toBe("ok");
  });
});

describe("reading a web page file", () => {
  it.runIf(mac)("fetches nothing it links to", async () => {
    const hits: string[] = [];
    const server = http.createServer((req, res) => (hits.push(req.url ?? ""), res.writeHead(200, { "content-type": "text/css" }).end("")));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    writeFileSync(p("Desktop", "page.html"), `<html><head><link rel="stylesheet" href="${base}/style.css"></head><body><p>Hello</p><img src="${base}/pixel.png"></body></html>`);
    try {
      expect(await textutil(p("Desktop", "page.html"))).toContain("Hello");
      expect(hits).toEqual([]);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
