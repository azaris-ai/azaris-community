// Files executor: every local_files_* tool, confined to
// the owner's shared folders ("roots").
//
// Confinement for an existing path (list, read, search hits, send):
//   1. expand `~`, require an absolute path, path.resolve (collapses `..`);
//   2. the lexical path must sit inside a root (else forbidden_path, before
//      touching the disk, so nothing outside the roots leaks existence);
//   3. no denylisted segment below the root (secrets: .ssh, .env*, id_rsa*, …);
//   4. fs.realpath, and the real path must sit inside a real root (no symlink
//      escape), with the denylist applied again to the real path;
//   5. a `.key`/`.pem` file is protected only when it is a PEM file (starts
//      with "-----BEGIN"), so Keynote decks (`.key`, a zip or a package) stay
//      visible;
//   6. nothing in a protected zone (protectedZone: macOS's own folders,
//      ~/Library, the hidden entries directly in home) unless a root was
//      shared inside that zone — what lets the whole disk or the whole home
//      folder be a root.
// For a path that may not exist yet (write, mkdir, move/save destinations) the
// same checks run on the nearest existing ancestor's realpath, and the final
// component must not be a symlink (no writing through links).
// Names are compared as APFS compares them on darwin (sameName): any case,
// composed or decomposed accents, "ſ" for "s". An entry to move or trash is
// checked under its name on disk, not the one the call typed. After an
// approval everything is resolved again: it must still be the same file.

import { constants as fsConstants, promises as fsp, realpathSync, type Dirent, type Stats } from "node:fs";
import path from "node:path";
import { CLOUD_UNDER_LIBRARY, denyClass, displayPath, foldPath, isDeniedName, isInside, samePath, segmentsBelow, SYSTEM_DIRS } from "../access/paths";
import { ToolError, type ContentBlock } from "../access/protocol";
import type { ToolApprovalRequest, ToolContext } from "../access/toolContext";
import { encodeForAgent, IMAGE_EXTS, type ImageCodec } from "./images";
import { mdfind as defaultMdfind, quarantine as defaultQuarantine, TEXTUTIL_EXTS, textutil as defaultTextutil, type Mdfind, type Textutil } from "./macTools";
import { extractPdfText } from "./pdfText";
import {
  checkTransferUrl,
  downloadFile,
  tempNameIn,
  TRANSFER_HOSTS,
  TRANSFER_MAX_BYTES,
  uploadFile,
  type TransferPolicy,
} from "./transfer";

export const READ_DEFAULT_BYTES = 200_000;
export const READ_MAX_BYTES = 2_000_000;
export const WRITE_MAX_BYTES = 2_000_000;
export const LIST_MAX_ENTRIES = 1000;
export const SEARCH_DEFAULT_LIMIT = 50;
export const SEARCH_MAX_LIMIT = 200;
/** Largest file read into memory for PDF text extraction / image downscaling. */
export const CONVERT_MAX_INPUT_BYTES = 100 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;

export interface FilesOptions {
  home: string;
  /** Absolute or `~`-prefixed root folders; a function is re-read on every call (settings can change). */
  roots: readonly string[] | (() => readonly string[]);
  caseInsensitive?: boolean;
  /** Image decode/resize (Electron nativeImage in the app). Without it images are "binary". */
  imageCodec?: ImageCodec | null;
  textutil?: Textutil;
  mdfind?: Mdfind;
  /** Moves a path to the macOS Trash (shell.trashItem in the app). */
  trash?: (absPath: string) => Promise<void>;
  /** Renames only when nothing is at `to` (EEXIST otherwise), through the helper in the app. */
  renameExclusive?: (from: string, to: string) => Promise<void>;
  /** Marks a file as downloaded, so Gatekeeper checks it when it's opened. */
  quarantine?: (file: string) => Promise<void>;
  transfer?: TransferPolicy;
}

interface Root {
  display: string; // "~/Desktop"
  lexical: string; // /Users/me/Desktop
  real: string | null; // realpath, null if missing
}

/** A path that may not exist yet, resolved for writing. */
interface Target {
  lex: string;
  shown: string;
  /** Real path of the nearest existing ancestor folder. */
  base: string;
  /** Folders to create below `base`, in order. */
  missing: string[];
  /** Real (would-be) parent folder = base + missing. */
  parent: string;
  final: string;
  existing: Stats | null;
  /** `base` as it was, to notice another folder in its place. */
  baseSt: Stats;
  /** An existing PEM-named file (.key/.pem). */
  sniff: boolean;
}

/** An existing entry, resolved without following its final component (move/trash source). */
interface Entry {
  lex: string;
  shown: string;
  parent: string;
  parentSt: Stats;
  final: string;
  st: Stats;
}

const ROOTS_SENTINEL = Symbol("roots");

function isCaseInsensitive(opts: { caseInsensitive?: boolean }): boolean {
  return opts.caseInsensitive ?? process.platform === "darwin";
}

/**
 * True when `file` is a regular file whose first bytes are "-----BEGIN" (a PEM
 * key/cert). Folders (Keynote packages) and zips (single-file Keynote) are not.
 * An unreadable file counts as protected.
 */
export async function isPemFile(file: string): Promise<boolean> {
  let fh: fsp.FileHandle;
  try {
    fh = await fsp.open(file, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return !(code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR");
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return false;
    const buf = Buffer.alloc(64);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString("latin1").replace(/^\u00ef\u00bb\u00bf/, "") /* UTF-8 BOM read as latin1 */.trimStart();
    return head.startsWith("-----BEGIN");
  } catch {
    return true;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/**
 * The protected zone `p` sits in, or null. Inside home: ~/Library (passwords,
 * browser cookies, Mail, Messages, app data; cloud drives excepted) and each
 * hidden entry directly in home, where tools keep tokens and API keys
 * (.config, .docker, .netrc, .zsh_history, …). Anywhere: the same two in any
 * other copy of a home folder (homeCopyZone). Outside home: macOS's own
 * folders, the hidden entries at the top of the disk (.Spotlight-V100,
 * .fseventsd, …) and of each other volume (.timemachine, …), and Time
 * Machine's Backups.backupdb. Only a root as broad as the disk or home reaches
 * these, and they stay out of it (FilesExecutor.isProtected).
 */
export function protectedZone(p: string, home: string, ci: boolean): string | null {
  if (isInside(p, home, ci)) {
    const first = segmentsBelow(p, home)[0];
    if (first === undefined) return null;
    if (first.startsWith(".")) return path.join(home, first);
    const lib = path.join(home, "Library");
    if (isInside(p, lib, ci)) return CLOUD_UNDER_LIBRARY.some((c) => isInside(p, path.join(lib, c), ci)) ? null : lib;
    return homeCopyZone(p, ci);
  }
  const copy = homeCopyZone(p, ci);
  if (copy !== null) return copy;
  const top = path.parse(p).root;
  const segs = segmentsBelow(p, top);
  if (segs[0]?.startsWith(".")) return path.join(top, segs[0]);
  if (segs[0] !== undefined && samePath(segs[0], "Volumes", ci)) {
    if (segs[1]?.startsWith(".")) return path.join(top, ...segs.slice(0, 2));
    if (segs[2]?.startsWith(".")) return path.join(top, ...segs.slice(0, 3));
  }
  const tm = segs.findIndex((s) => samePath(s, "Backups.backupdb", ci));
  if (tm >= 0) return path.join(top, ...segs.slice(0, tm + 1));
  return SYSTEM_DIRS.find((d) => isInside(p, d, ci)) ?? null;
}

/**
 * Library (cloud drives excepted) or a hidden entry in a home folder other
 * than this user's at its usual place: another user's (/Users/example/.config),
 * one in a Time Machine backup or on another disk (…/Users/me/Library/Messages),
 * or one copied in (~/Desktop/Old Mac/Users/me/.zsh_history). With the whole
 * disk shared, these copies hold the same secrets as ~/Library and home's
 * hidden files.
 */
function homeCopyZone(p: string, ci: boolean): string | null {
  const segs = p.split(path.sep);
  for (let i = 0; i + 2 < segs.length; i++) {
    if (!samePath(segs[i]!, "Users", ci) || segs[i + 1] === "") continue;
    const below = segs[i + 2]!;
    const zone = segs.slice(0, i + 3).join(path.sep);
    if (below.startsWith(".")) return zone;
    if (!samePath(below, "Library", ci)) continue;
    const next = segs[i + 3];
    if (next !== undefined && CLOUD_UNDER_LIBRARY.some((c) => samePath(next, c, ci))) continue;
    return zone;
  }
  return null;
}

/** Entries every folder may have; they say nothing about it. */
const FINDER_FILES = [".DS_Store", ".localized"];

/** A stored root as a path: `~` itself is the home folder (expandPath reads it as "list the roots"). */
export function rootPath(root: string, home: string): string | null {
  if (root === "~" || root === "~/") return path.resolve(home);
  const lex = expandPath(root, home);
  return lex === ROOTS_SENTINEL ? null : lex;
}

/** `~`-expansion + absolute check. Returns the sentinel for "" / "~" (list roots). */
export function expandPath(p: unknown, home: string): string | typeof ROOTS_SENTINEL {
  if (p === undefined || p === null) return ROOTS_SENTINEL;
  if (typeof p !== "string") throw new ToolError("invalid", "path must be a string.");
  if (p.includes("\0")) throw new ToolError("invalid", "path contains a NUL byte.");
  if (p === "" || p === "~" || p === "~/") return ROOTS_SENTINEL;
  let abs: string;
  if (p.startsWith("~/")) abs = path.join(home, p.slice(2));
  else if (p.startsWith("~")) throw new ToolError("invalid", "Only ~ (your home folder) is supported, not ~user.");
  else if (path.isAbsolute(p)) abs = p;
  else throw new ToolError("invalid", `path must be absolute or start with ~ (got "${p}").`);
  return path.resolve(abs);
}

function errCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

function fsError(err: unknown, shown: string, verb = "read"): ToolError {
  const code = errCode(err);
  if (code === "ENOENT" || code === "ENOTDIR") return new ToolError("not_found", `${shown} doesn't exist.`);
  if (code === "EPERM" || code === "EACCES") {
    return new ToolError(
      "denied",
      `macOS blocked Azaris from ${verb === "read" ? "reading" : "changing"} ${shown}. The owner can allow it in System Settings → Privacy & Security → Files and Folders → Azaris.`,
    );
  }
  if (code === "ELOOP") return new ToolError("invalid", `${shown} is a symlink loop.`);
  if (code === "ENOSPC") return new ToolError("internal", `The disk is full; couldn't write ${shown}.`);
  if (code === "EROFS") return new ToolError("denied", `${shown} is on a read-only disk.`);
  return new ToolError("internal", `Couldn't ${verb} ${shown} (${code ?? (err as Error)?.message ?? "error"}).`);
}

/** Throws the denied/timeout errors unless the owner allowed it. */
export async function requireApproval(ctx: ToolContext, req: ToolApprovalRequest, shown: string): Promise<void> {
  const outcome = await ctx.approve(req);
  if (outcome === "allow") return;
  if (outcome === "timeout") throw new ToolError("timeout", "The owner didn't answer the approval on their Mac within 2 minutes.");
  throw new ToolError("denied", `The owner declined "${req.action}" on ${shown}.`);
}

function optBool(v: unknown, name: string): boolean {
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") throw new ToolError("invalid", `${name} must be true or false.`);
  return v;
}

function reqString(v: unknown, name: string): string {
  if (typeof v !== "string" || v === "") throw new ToolError("invalid", `${name} is required.`);
  return v;
}

/** The whole of `content`, plus its size (approval window detail). */
export function contentPreview(content: string): string {
  return `${content}\n\n(${humanSize(Buffer.byteLength(content))} total)`;
}

/** The same file or folder as before? */
function sameFile(a: Stats | null, b: Stats | null): boolean {
  return a === null || b === null ? a === b : a.ino === b.ino && a.dev === b.dev;
}

function changedErr(shown: string): ToolError {
  return new ToolError("invalid", `${shown} changed while the owner was being asked, so nothing was done. Look at it again, then retry.`);
}

export class FilesExecutor {
  private readonly home: string;
  /** home's realpath, for the protected zones of real paths. */
  private readonly realHome: string;
  private readonly ci: boolean;
  private readonly transfer: TransferPolicy;

  constructor(private readonly opts: FilesOptions) {
    this.home = path.resolve(opts.home);
    try {
      this.realHome = realpathSync(this.home);
    } catch {
      this.realHome = this.home;
    }
    this.ci = isCaseInsensitive(opts);
    this.transfer = opts.transfer ?? { hosts: TRANSFER_HOSTS };
  }

  show(p: string): string {
    return displayPath(p, this.home, this.ci);
  }

  private rootList(): readonly string[] {
    return typeof this.opts.roots === "function" ? this.opts.roots() : this.opts.roots;
  }

  /** The shared folders in display form (for hello `roots`). */
  rootsDisplay(): string[] {
    const out: string[] = [];
    for (const r of this.rootList()) {
      const lex = rootPath(r, this.home);
      if (lex !== null) out.push(this.show(lex));
    }
    return out;
  }

  private async roots(): Promise<Root[]> {
    const out: Root[] = [];
    for (const r of this.rootList()) {
      const lex = rootPath(r, this.home);
      if (lex === null) continue;
      const real = await fsp.realpath(lex).catch(() => null);
      out.push({ display: this.show(lex), lexical: lex, real });
    }
    return out;
  }

  /**
   * expandPath, except that "~" names the home folder itself once a root
   * covers it (home or the whole disk shared): a root listed as "~" must open
   * when listed. Otherwise "~", like "", lists the roots.
   */
  private expand(p: unknown): string | typeof ROOTS_SENTINEL {
    const lex = expandPath(p, this.home);
    if (lex !== ROOTS_SENTINEL || (p !== "~" && p !== "~/")) return lex;
    const covered = this.rootList().some((r) => {
      const root = rootPath(r, this.home);
      return root !== null && isInside(this.home, root, this.ci);
    });
    return covered ? this.home : lex;
  }

  /**
   * Whether `p` is in a protected zone (protectedZone) that no root holding
   * `p` was shared inside of: the whole disk never shows /System or
   * ~/Library, but a cloud drive or a folder the owner picked stays theirs.
   * `real` picks the roots' and home's realpaths over their lexical forms.
   */
  private isProtected(p: string, roots: Root[], real: boolean): boolean {
    const zone = protectedZone(p, real ? this.realHome : this.home, this.ci);
    if (zone === null) return false;
    return !roots.some((r) => {
      const base = real ? r.real : r.lexical;
      return base !== null && isInside(p, base, this.ci) && isInside(base, zone, this.ci);
    });
  }

  /** The home folder or a disk's top: too broad for an "always allow" there. */
  private broadScope(dir: string): boolean {
    return path.parse(dir).root === dir || samePath(dir, this.realHome, this.ci) || samePath(dir, this.home, this.ci);
  }

  private outside(shown: string, roots: Root[]): ToolError {
    const list = roots.map((r) => r.display).join(", ");
    return new ToolError("forbidden_path", `${shown} is outside the folders shared with Azaris (${list || "none"}).`);
  }

  private protectedErr(shown: string): ToolError {
    return new ToolError("forbidden_path", `${shown} is a protected file (secrets and keys are never shared).`);
  }

  private zoneErr(shown: string): ToolError {
    return new ToolError("forbidden_path", `${shown} is private: macOS system files, Time Machine's own folders, and app data in Library and the hidden settings files of any home folder (yours, another user's, or a copy in a backup) are never shared.`);
  }

  /** Steps 1–3: lexical root + denylist. Returns the matched root base and the segments below it. */
  private async lexical(p: unknown, what: string): Promise<{ lex: string; shown: string; roots: Root[]; segs: string[] }> {
    const lex = this.expand(p);
    if (lex === ROOTS_SENTINEL) throw new ToolError("invalid", `${what} must name a file or folder inside a shared folder.`);
    const shown = this.show(lex);
    const roots = await this.roots();
    const lexRoot = roots.find((r) => isInside(lex, r.lexical, this.ci) || (r.real !== null && isInside(lex, r.real, this.ci)));
    if (!lexRoot) throw this.outside(shown, roots);
    const base = isInside(lex, lexRoot.lexical, this.ci) ? lexRoot.lexical : lexRoot.real!;
    const segs = segmentsBelow(lex, base);
    if (segs.some(isDeniedName)) throw this.protectedErr(shown);
    if (this.isProtected(lex, roots, false)) throw this.zoneErr(shown);
    return { lex, shown, roots, segs };
  }

  /** Step 4: `real` must be inside a real root with no denied segment. Returns that root. */
  private confineReal(real: string, shown: string, roots: Root[]): Root {
    const realRoot = roots.find((r) => r.real !== null && isInside(real, r.real, this.ci));
    if (!realRoot || realRoot.real === null) {
      throw new ToolError("forbidden_path", `${shown} points outside the folders shared with Azaris.`);
    }
    if (segmentsBelow(real, realRoot.real).some(isDeniedName)) throw this.protectedErr(shown);
    if (this.isProtected(real, roots, true)) throw this.zoneErr(shown);
    return realRoot;
  }

  private isRootItself(real: string, roots: Root[]): boolean {
    return roots.some((r) => r.real !== null && samePath(real, r.real, this.ci));
  }

  /** Resolves a user path to a real path inside a root, or throws a ToolError. */
  async resolve(p: unknown): Promise<string> {
    const { lex, shown, roots } = await this.lexical(p, "path");
    let real: string;
    try {
      real = await fsp.realpath(lex);
    } catch (err) {
      throw fsError(err, shown);
    }
    this.confineReal(real, shown, roots);
    if ((denyClass(path.basename(real)) === "sniff" || denyClass(path.basename(lex)) === "sniff") && (await isPemFile(real))) {
      throw this.protectedErr(shown);
    }
    return real;
  }

  /** For write/mkdir/destinations: the target may not exist; confine its nearest existing ancestor. */
  private async resolveTarget(p: unknown, what: string): Promise<Target> {
    const { lex, shown, roots, segs } = await this.lexical(p, what);
    if (segs.length === 0) throw new ToolError("invalid", `${shown} is a shared folder itself; pick a path inside it.`);
    const missing: string[] = [];
    let dir = path.dirname(lex);
    for (;;) {
      try {
        const st = await fsp.stat(dir);
        if (!st.isDirectory()) throw new ToolError("invalid", `${this.show(dir)} is a file, not a folder.`);
        break;
      } catch (err) {
        if (err instanceof ToolError) throw err;
        const code = errCode(err);
        if (code !== "ENOENT") throw fsError(err, this.show(dir), "change");
        const up = path.dirname(dir);
        if (up === dir) throw new ToolError("not_found", `${shown}: no parent folder exists.`);
        missing.unshift(path.basename(dir));
        dir = up;
      }
    }
    let base: string;
    let baseSt: Stats;
    try {
      base = await fsp.realpath(dir);
      baseSt = await fsp.stat(base);
    } catch (err) {
      throw fsError(err, this.show(dir), "change");
    }
    const realRoot = this.confineReal(base, shown, roots);
    const parent = path.join(base, ...missing);
    const final = path.join(parent, path.basename(lex));
    if (segmentsBelow(final, realRoot.real!).some(isDeniedName)) throw this.protectedErr(shown);
    if (this.isProtected(final, roots, true)) throw this.zoneErr(shown);
    if (this.isRootItself(final, roots)) throw new ToolError("invalid", `${shown} is a shared folder itself; pick a path inside it.`);
    let existing: Stats | null = null;
    if (missing.length === 0) {
      try {
        existing = await fsp.lstat(final);
      } catch (err) {
        if (errCode(err) !== "ENOENT") throw fsError(err, shown, "change");
      }
    }
    if (existing?.isSymbolicLink()) {
      throw new ToolError("forbidden_path", `${shown} is a symlink; Azaris won't write through links.`);
    }
    const disk = existing ? await this.nameOnDisk(parent, path.basename(lex), existing) : path.basename(lex);
    if (isDeniedName(disk)) throw this.protectedErr(shown);
    if (this.isProtected(path.join(parent, disk), roots, true)) throw this.zoneErr(shown);
    return { lex, shown, base, baseSt, missing, parent, final, existing, sniff: existing !== null && denyClass(disk) === "sniff" };
  }

  /** The target again, after the owner was asked: still the same place, with the same thing (or nothing) in it. */
  private async recheckTarget(t: Target, p: unknown, what: string): Promise<Target> {
    const now = await this.resolveTarget(p, what);
    // Another call may have made a missing parent folder meanwhile; the path is what counts.
    const samePlace = now.final === t.final && (now.base !== t.base || sameFile(now.baseSt, t.baseSt));
    if (!samePlace || !sameFile(now.existing, t.existing)) throw changedErr(t.shown);
    return now;
  }

  /** The same for a move/trash source. */
  private async recheckEntry(e: Entry, p: unknown, what: string): Promise<Entry> {
    const now = await this.resolveEntry(p, what);
    if (now.final !== e.final || !sameFile(now.st, e.st) || !sameFile(now.parentSt, e.parentSt)) throw changedErr(e.shown);
    return now;
  }

  /**
   * What the disk calls `parent`/`typed`: a lookup ignores case and accents'
   * form, and on some disks invisible characters, so the typed name can hide
   * a protected one.
   */
  private async nameOnDisk(parent: string, typed: string, st: Stats): Promise<string> {
    const full = path.join(parent, typed);
    if (!st.isSymbolicLink()) return path.basename(await fsp.realpath(full).catch(() => full));
    const names = await fsp.readdir(parent).catch((): string[] => []);
    if (names.includes(typed)) return typed;
    for (const n of names) {
      if (sameFile(await fsp.lstat(path.join(parent, n)).catch(() => null), st)) return n;
    }
    return typed;
  }

  /**
   * Moving a home folder's copy (…/Users/<name>), or the Users folder that
   * holds some, takes its Library and hidden files out of the protection
   * their place gives them (homeCopyZone).
   */
  private async uncoversHome(from: Entry, to: string): Promise<boolean> {
    if (!from.st.isDirectory()) return false;
    const isUsers = (p: string) => samePath(path.basename(p), "Users", this.ci);
    const holdsPrivate = async (dir: string) =>
      (await fsp.readdir(dir).catch((): string[] => [])).some((n) => (n.startsWith(".") && !FINDER_FILES.includes(n)) || samePath(n, "Library", this.ci));
    if (isUsers(from.parent) && !isUsers(path.dirname(to)) && (await holdsPrivate(from.final))) return true;
    if (!isUsers(from.final) || isUsers(to)) return false;
    for (const n of await fsp.readdir(from.final).catch((): string[] => [])) {
      if (await holdsPrivate(path.join(from.final, n))) return true;
    }
    return false;
  }

  /** For move/trash sources: the entry itself (a symlink is moved, not followed). */
  private async resolveEntry(p: unknown, what: string): Promise<Entry> {
    const { lex, shown, roots, segs } = await this.lexical(p, what);
    if (segs.length === 0) throw new ToolError("invalid", `${shown} is a shared folder itself; Azaris can't move or delete it.`);
    let parent: string;
    let parentSt: Stats;
    try {
      parent = await fsp.realpath(path.dirname(lex));
      parentSt = await fsp.stat(parent);
    } catch (err) {
      throw fsError(err, shown);
    }
    this.confineReal(parent, shown, roots);
    const typed = path.join(parent, path.basename(lex));
    if (this.isProtected(typed, roots, true)) throw this.zoneErr(shown);
    let st: Stats;
    try {
      st = await fsp.lstat(typed);
    } catch (err) {
      throw fsError(err, shown);
    }
    const final = path.join(parent, await this.nameOnDisk(parent, path.basename(lex), st));
    if (isDeniedName(path.basename(final))) throw this.protectedErr(shown);
    if (this.isProtected(final, roots, true)) throw this.zoneErr(shown);
    if (this.isRootItself(final, roots)) throw new ToolError("invalid", `${shown} is a shared folder itself; Azaris can't move or delete it.`);
    if (st.isFile() && denyClass(path.basename(final)) === "sniff" && (await isPemFile(final))) throw this.protectedErr(shown);
    return { lex, shown, parent, parentSt, final, st };
  }

  private async makeDirs(t: Target): Promise<void> {
    let d = t.base;
    for (const seg of t.missing) {
      d = path.join(d, seg);
      try {
        await fsp.mkdir(d);
      } catch (err) {
        if (errCode(err) !== "EEXIST") throw fsError(err, this.show(d), "change");
        const st = await fsp.lstat(d);
        if (!st.isDirectory()) throw new ToolError("invalid", `${this.show(d)} is not a folder.`);
      }
    }
  }

  /** "in ~/Documents" for a target's lexical parent. */
  private folderLabel(lex: string): string {
    return `in ${this.show(path.dirname(lex))}`;
  }

  /** The "always allow in this folder" offer for a write to `t`; none in the home folder or at a disk's top, where it would cover everything. */
  private alwaysIn(t: Target): { always?: { class: "write"; scope: string; label: string } } {
    return this.broadScope(t.parent) ? {} : { always: { class: "write", scope: t.parent, label: this.folderLabel(t.lex) } };
  }

  // ---------- reads (free) ----------

  async list(args: Record<string, unknown>): Promise<string> {
    const lex = this.expand(args.path);
    if (lex === ROOTS_SENTINEL) return this.listRoots();
    const real = await this.resolve(args.path);
    const roots = await this.roots();
    const shown = this.show(lex);
    let st: Stats;
    try {
      st = await fsp.stat(real);
    } catch (err) {
      throw fsError(err, shown);
    }
    if (!st.isDirectory()) throw new ToolError("invalid", `${shown} is a file, not a folder. Use local_files_read to read it.`);
    let entries: Dirent[];
    try {
      entries = await fsp.readdir(real, { withFileTypes: true });
    } catch (err) {
      throw fsError(err, shown);
    }
    const visible: Dirent[] = [];
    for (const e of entries) {
      const cls = denyClass(e.name);
      if (cls === "deny") continue;
      if (cls === "sniff" && (await isPemFile(path.join(real, e.name)))) continue;
      if (this.isProtected(path.join(real, e.name), roots, true)) continue;
      visible.push(e);
    }
    visible.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" }));
    const lines: string[] = [];
    for (const e of visible.slice(0, LIST_MAX_ENTRIES)) {
      let ls: Stats;
      try {
        ls = await fsp.lstat(path.join(real, e.name));
      } catch {
        continue; // vanished between readdir and lstat
      }
      lines.push(formatEntry(ls, e.name));
    }
    if (visible.length > LIST_MAX_ENTRIES) {
      lines.push(`… ${visible.length - LIST_MAX_ENTRIES} more entries not shown`);
    }
    return lines.length ? lines.join("\n") : "(empty folder)";
  }

  private async listRoots(): Promise<string> {
    const lines: string[] = [];
    for (const r of await this.roots()) {
      if (r.real === null) continue;
      try {
        const st = await fsp.stat(r.real);
        if (st.isDirectory()) lines.push(`dir\t-\t${st.mtime.toISOString()}\t${r.display}`);
      } catch {
        // unreadable root (e.g. TCC not granted yet): still list it so the agent knows it exists
        lines.push(`dir\t-\t-\t${r.display}`);
      }
    }
    return lines.length ? lines.join("\n") : "(no shared folders)";
  }

  async read(args: Record<string, unknown>, signal?: AbortSignal): Promise<ContentBlock[]> {
    const maxBytes = parseMaxBytes(args.max_bytes);
    const lex = this.expand(args.path);
    if (lex === ROOTS_SENTINEL) throw new ToolError("invalid", "path must name a file.");
    const real = await this.resolve(args.path);
    const shown = this.show(lex);
    let fh: fsp.FileHandle;
    try {
      // O_NONBLOCK so a FIFO can't hang the read; we reject non-files below.
      fh = await fsp.open(real, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    } catch (err) {
      throw fsError(err, shown);
    }
    let st: Stats;
    let head: Buffer;
    try {
      st = await fh.stat();
      if (st.isDirectory()) throw new ToolError("invalid", `${shown} is a folder. Use local_files_list to see what's in it.`);
      if (!st.isFile()) throw new ToolError("invalid", `${shown} is not a regular file.`);
      const ext = path.extname(real).toLowerCase();
      head = await readFrom(fh, Math.min(st.size, 8));
      const isPdf = ext === ".pdf" || head.toString("latin1").startsWith("%PDF-");
      if (isPdf || (IMAGE_EXTS.has(ext) && this.opts.imageCodec)) {
        if (st.size > CONVERT_MAX_INPUT_BYTES) throw this.binary(real, st.size);
        if (isPdf) return [{ type: "text", text: await this.pdfText(await readFrom(fh, st.size), maxBytes, shown, signal) }];
        return [await this.image(real, st.size, shown)];
      }
      if (TEXTUTIL_EXTS.has(ext)) {
        const text = await (this.opts.textutil ?? defaultTextutil)(real, signal);
        return [{ type: "text", text: capText(text, maxBytes, "converted text") || "(no text in this document)" }];
      }
      const want = Math.min(st.size, maxBytes);
      const data = await readFrom(fh, want);
      const truncated = st.size > data.length;
      const text = decodeText(data, truncated);
      if (text === null) throw this.binary(real, st.size);
      if (st.size === 0) return [{ type: "text", text: "(empty file)" }];
      if (truncated) {
        return [
          {
            type: "text",
            text: `${text}\n\n[Truncated: showing the first ${data.length} of ${st.size} bytes. Pass a larger max_bytes (up to ${READ_MAX_BYTES}) to read more.]`,
          },
        ];
      }
      return [{ type: "text", text }];
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw fsError(err, shown);
    } finally {
      await fh.close().catch(() => undefined);
    }
  }

  private binary(real: string, size: number): ToolError {
    return new ToolError(
      "invalid",
      `binary file (${guessMime(real)}, ${humanSize(size)}) — use local_files_send_to_agent to copy it to your workspace`,
    );
  }

  private async pdfText(data: Buffer, maxBytes: number, shown: string, signal?: AbortSignal): Promise<string> {
    const r = await extractPdfText(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), maxBytes, signal);
    const hasText = r.text.replace(/--- page \d+ ---/g, "").trim().length > 0;
    if (!hasText) {
      return `(${shown}: ${r.pages} page${r.pages === 1 ? "" : "s"}, no text layer — it may be scanned images. Use local_files_send_to_agent to copy it to your workspace.)`;
    }
    const capped = capText(r.text, maxBytes, "extracted text");
    if (r.truncated && capped === r.text) {
      return `${capped}\n\n[Truncated: stopped after page ${r.pagesRead} of ${r.pages}. Pass a larger max_bytes (up to ${READ_MAX_BYTES}) to read more.]`;
    }
    return capped;
  }

  private async image(real: string, size: number, shown: string): Promise<ContentBlock> {
    const codec = this.opts.imageCodec;
    if (!codec) throw this.binary(real, size);
    const img = await codec.decode(real);
    if (!img || img.width === 0 || img.height === 0) {
      throw new ToolError("invalid", `Couldn't decode ${shown} as an image. Use local_files_send_to_agent to copy it to your workspace.`);
    }
    try {
      const enc = encodeForAgent(img);
      return { type: "image", data: enc.data.toString("base64"), mimeType: enc.mimeType };
    } catch {
      throw new ToolError("invalid", `${shown} is too large to show as an image. Use local_files_send_to_agent to copy it to your workspace.`);
    }
  }

  async search(args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const query = reqString(args.query, "query").trim();
    if (!query) throw new ToolError("invalid", "query is required.");
    if (query.length > 500) throw new ToolError("invalid", "query is too long (max 500 characters).");
    const limit = parseLimit(args.limit);
    const roots = await this.roots();
    let dirs: string[];
    if (args.path !== undefined && args.path !== null && args.path !== "" && args.path !== "~") {
      const real = await this.resolve(args.path);
      const st = await fsp.stat(real).catch((err: unknown) => {
        throw fsError(err, this.show(real));
      });
      if (!st.isDirectory()) throw new ToolError("invalid", "path must be a folder to search in.");
      dirs = [real];
    } else {
      dirs = roots.flatMap((r) => (r.real === null ? [] : [r.real]));
    }
    const run = this.opts.mdfind ?? defaultMdfind;
    const found: string[] = [];
    const seen = new Set<string>();
    let more = false;
    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      outer: for (const dir of dirs) {
        for await (const hit of run(dir, query, ctl.signal)) {
          if (signal?.aborted) throw new ToolError("timeout", "The search was cancelled.");
          const shown = await this.confineHit(hit, roots);
          if (shown === null || seen.has(foldPath(shown, this.ci))) continue;
          if (found.length >= limit) {
            more = true;
            break outer;
          }
          seen.add(foldPath(shown, this.ci));
          found.push(shown);
        }
      }
    } finally {
      ctl.abort();
      signal?.removeEventListener("abort", onAbort);
    }
    if (found.length === 0) return "(no matches)";
    if (more) found.push(`… more matches not shown (limit ${limit})`);
    return found.join("\n");
  }

  /** A Spotlight hit → its `~`-relative display path, or null when it's outside the roots or protected. */
  private async confineHit(hit: string, roots: Root[]): Promise<string | null> {
    if (!path.isAbsolute(hit)) return null;
    let real: string;
    try {
      real = await fsp.realpath(hit);
    } catch {
      return null;
    }
    const root = roots.find((r) => r.real !== null && isInside(real, r.real, this.ci));
    if (!root || root.real === null) return null;
    const segs = segmentsBelow(real, root.real);
    if (segs.some(isDeniedName)) return null;
    if (this.isProtected(real, roots, true)) return null;
    if (denyClass(path.basename(real)) === "sniff" && (await isPemFile(real))) return null;
    return segs.length ? `${root.display}/${segs.join("/")}` : root.display;
  }

  async sendToAgent(args: Record<string, unknown>, ctx: ToolContext): Promise<ContentBlock[]> {
    const lex = this.expand(args.path);
    if (lex === ROOTS_SENTINEL) throw new ToolError("invalid", "path must name a file.");
    const upload = args.upload;
    if (typeof upload !== "object" || upload === null) {
      throw new ToolError("invalid", "This call is missing the upload URL Azaris adds; Azaris may need updating.");
    }
    const u = upload as Record<string, unknown>;
    const url = checkTransferUrl(u.url, this.transfer);
    const cap =
      typeof u.max_bytes === "number" && Number.isFinite(u.max_bytes) && u.max_bytes > 0 ? Math.min(u.max_bytes, TRANSFER_MAX_BYTES) : TRANSFER_MAX_BYTES;
    const real = await this.resolve(args.path);
    const shown = this.show(lex);
    let st: Stats;
    try {
      st = await fsp.stat(real);
    } catch (err) {
      throw fsError(err, shown);
    }
    if (st.isDirectory()) throw new ToolError("invalid", `${shown} is a folder; send files one at a time.`);
    if (!st.isFile()) throw new ToolError("invalid", `${shown} is not a regular file.`);
    if (st.size > cap) throw new ToolError("invalid", `${shown} is ${humanSize(st.size)}; the limit is ${humanSize(cap)}.`);
    let sha256: string;
    try {
      ({ sha256 } = await uploadFile(url, real, st.size, ctx.signal));
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw fsError(err, shown);
    }
    const body = { uploaded: true, size: st.size, mime: guessMime(real), sha256, name: path.basename(lex) };
    return [{ type: "text", text: JSON.stringify(body) }];
  }

  // ---------- writes (ask) ----------

  async write(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    if (typeof args.content !== "string") throw new ToolError("invalid", "content must be a string.");
    const content = args.content;
    const enc = args.encoding;
    if (enc !== undefined && enc !== null && enc !== "utf8" && enc !== "utf-8") throw new ToolError("invalid", 'encoding must be "utf8" (text only).');
    const overwrite = optBool(args.overwrite, "overwrite");
    const bytes = Buffer.byteLength(content);
    if (bytes > WRITE_MAX_BYTES) throw new ToolError("invalid", `content is ${humanSize(bytes)}; the limit is ${humanSize(WRITE_MAX_BYTES)}.`);
    let t = await this.resolveTarget(args.path, "path");
    if (t.existing?.isDirectory()) throw new ToolError("invalid", `${t.shown} is a folder.`);
    if (t.existing && !overwrite) throw new ToolError("invalid", `${t.shown} already exists. Pass overwrite: true to replace it.`);
    if (t.sniff && (await isPemFile(t.final))) throw this.protectedErr(t.shown);
    await requireApproval(
      ctx,
      {
        action: t.existing ? "Replace a file" : "Save a file",
        summary: t.shown,
        detail: contentPreview(content),
        ...this.alwaysIn(t),
      },
      t.shown,
    );
    this.checkAborted(ctx);
    t = await this.recheckTarget(t, args.path, "path");
    try {
      await this.makeDirs(t);
      if (t.existing) {
        const tmp = tempNameIn(t.parent);
        await fsp.writeFile(tmp, content, { flag: "wx", mode: 0o644 });
        try {
          await this.quarantine(tmp);
          await fsp.rename(tmp, t.final);
        } catch (err) {
          await fsp.rm(tmp, { force: true });
          throw err;
        }
      } else {
        await fsp.writeFile(t.final, content, { flag: "wx", mode: 0o644 });
        await this.quarantine(t.final);
      }
    } catch (err) {
      if (err instanceof ToolError) throw err;
      if (errCode(err) === "EEXIST") throw new ToolError("invalid", `${t.shown} already exists. Pass overwrite: true to replace it.`);
      throw fsError(err, t.shown, "change");
    }
    return `Saved ${t.shown} (${humanSize(bytes)}).`;
  }

  async mkdir(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    let t = await this.resolveTarget(args.path, "path");
    if (t.existing) {
      if (t.existing.isDirectory()) return `${t.shown} already exists.`;
      throw new ToolError("invalid", `${t.shown} already exists as a file.`);
    }
    await requireApproval(
      ctx,
      { action: "Create a folder", summary: t.shown, ...this.alwaysIn(t) },
      t.shown,
    );
    this.checkAborted(ctx);
    if ((await fsp.lstat(t.final).catch(() => null))?.isDirectory()) return `${t.shown} already exists.`;
    t = await this.recheckTarget(t, args.path, "path");
    try {
      await this.makeDirs(t);
      await fsp.mkdir(t.final);
    } catch (err) {
      if (errCode(err) === "EEXIST") return `${t.shown} already exists.`;
      if (err instanceof ToolError) throw err;
      throw fsError(err, t.shown, "change");
    }
    return `Created ${t.shown}.`;
  }

  async trash(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const e = await this.resolveEntry(args.path, "path");
    const trash = this.opts.trash;
    if (!trash) throw new ToolError("unsupported", "Moving to the Trash isn't available on this Mac.");
    await requireApproval(
      ctx,
      // Never "always": no `always` field.
      { action: "Move to Trash", summary: e.st.isDirectory() ? `${e.shown} (folder and everything in it)` : e.shown },
      e.shown,
    );
    this.checkAborted(ctx);
    await this.recheckEntry(e, args.path, "path");
    try {
      await trash(e.final);
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw new ToolError("internal", `macOS couldn't move ${e.shown} to the Trash (${(err as Error)?.message ?? "error"}).`);
    }
    return `Moved ${e.shown} to the Trash.`;
  }

  async move(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const overwrite = optBool(args.overwrite, "overwrite");
    const from = await this.resolveEntry(args.from, "from");
    const toRaw = reqString(args.to, "to");
    const toPath = await this.intoFolder(toRaw, path.basename(from.lex), from.st);
    let t = await this.resolveTarget(toPath, "to");
    const sameEntry = t.existing !== null && t.existing.ino === from.st.ino && t.existing.dev === from.st.dev;
    if (t.existing && !sameEntry) {
      if (t.existing.isDirectory()) throw new ToolError("invalid", `${t.shown} is an existing folder; Azaris won't replace a folder.`);
      if (!overwrite) throw new ToolError("invalid", `${t.shown} already exists. Pass overwrite: true to replace it.`);
    }
    if (from.st.isDirectory() && isInside(t.final, from.final, this.ci) && !samePath(t.final, from.final, this.ci)) {
      throw new ToolError("invalid", "Can't move a folder into itself.");
    }
    if (await this.uncoversHome(from, t.final)) throw this.zoneErr(from.shown);
    const fromLabel = this.show(path.dirname(from.lex));
    const toLabel = this.show(path.dirname(t.lex));
    const sameFolder = samePath(from.parent, t.parent, this.ci);
    await requireApproval(
      ctx,
      {
        action: from.st.isDirectory() ? "Move a folder" : "Move a file",
        summary: `${from.shown} → ${t.shown}`,
        ...(t.existing && !sameEntry ? { detail: `Replaces the existing ${t.shown}.` } : {}),
        // No "always" when either end is the home folder or a disk's top.
        ...(this.broadScope(from.parent) || this.broadScope(t.parent)
          ? {}
          : {
              always: {
                class: "write" as const,
                scope: from.parent,
                label: sameFolder ? `in ${fromLabel}` : `in ${fromLabel} and ${toLabel}`,
                ...(sameFolder ? {} : { alsoScope: t.parent }),
              },
            }),
      },
      from.shown,
    );
    this.checkAborted(ctx);
    await this.recheckEntry(from, args.from, "from");
    t = await this.recheckTarget(t, toPath, "to");
    try {
      await this.makeDirs(t);
      if (t.existing) await fsp.rename(from.final, t.final);
      else await this.renameNew(from.final, t.final);
    } catch (err) {
      if (err instanceof ToolError) throw err;
      if (errCode(err) === "EEXIST") throw changedErr(t.shown);
      if (errCode(err) === "EXDEV") throw new ToolError("invalid", `${from.shown} and ${t.shown} are on different disks; Azaris can only move within one disk.`);
      throw fsError(err, from.shown, "change");
    }
    return `Moved ${from.shown} to ${t.shown}.`;
  }

  /** A rename that never replaces what turned up at `to` since it was checked. */
  private async renameNew(from: string, to: string): Promise<void> {
    if (this.opts.renameExclusive) {
      try {
        return await this.opts.renameExclusive(from, to);
      } catch (err) {
        if (errCode(err) !== "ENOTSUP") throw err; // this disk has no such rename: check, then rename
      }
    }
    const there = await fsp.lstat(to).catch(() => null);
    if (there) throw Object.assign(new Error("exists"), { code: "EEXIST" });
    await fsp.rename(from, to);
  }

  /** Best effort: a disk without extended attributes can't hold the mark. */
  private async quarantine(file: string): Promise<void> {
    await (this.opts.quarantine ?? defaultQuarantine)(file).catch(() => undefined);
  }

  /** `to` naming an existing folder (or ending in "/") means "into that folder". */
  private async intoFolder(to: string, name: string, src: Stats | null): Promise<string> {
    if (to.endsWith("/")) return to + name;
    const lex = this.expand(to);
    if (lex === ROOTS_SENTINEL) return to;
    try {
      const st = await fsp.stat(lex);
      const same = src !== null && st.ino === src.ino && st.dev === src.dev;
      if (st.isDirectory() && !same) return path.join(to, name);
    } catch {
      // doesn't exist (or unreadable): treat `to` as the full destination
    }
    return to;
  }

  async saveFromAgent(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const workspacePath = reqString(args.workspace_path, "workspace_path");
    const overwrite = optBool(args.overwrite, "overwrite");
    const dl = args.download;
    if (typeof dl !== "object" || dl === null) {
      throw new ToolError("invalid", "This call is missing the download URL Azaris adds; Azaris may need updating.");
    }
    const d = dl as Record<string, unknown>;
    const url = checkTransferUrl(d.url, this.transfer);
    if (typeof d.size !== "number" || !Number.isInteger(d.size) || d.size < 0) throw new ToolError("invalid", "download.size is missing.");
    if (typeof d.sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(d.sha256)) throw new ToolError("invalid", "download.sha256 is missing.");
    const size = d.size;
    const sha256 = d.sha256;
    const mime = typeof d.mime === "string" && d.mime ? d.mime : "application/octet-stream";
    if (size > TRANSFER_MAX_BYTES) throw new ToolError("invalid", `The file is ${humanSize(size)}; the limit is ${humanSize(TRANSFER_MAX_BYTES)}.`);
    const name = path.posix.basename(workspacePath) || "file";
    const destRaw = await this.intoFolder(reqString(args.dest_path, "dest_path"), name, null);
    let t = await this.resolveTarget(destRaw, "dest_path");
    if (t.existing?.isDirectory()) throw new ToolError("invalid", `${t.shown} is a folder.`);
    if (t.existing && !overwrite) throw new ToolError("invalid", `${t.shown} already exists. Pass overwrite: true to replace it.`);
    if (t.sniff && (await isPemFile(t.final))) throw this.protectedErr(t.shown);
    const agent = ctx.agentName || "your agent";
    await requireApproval(
      ctx,
      {
        action: `Save a file from ${agent}`,
        summary: t.shown + (t.existing ? " (replaces the existing file)" : ""),
        detail: `${name} · ${humanSize(size)} · ${mime}\nFrom the agent's workspace: ${workspacePath}`,
        ...this.alwaysIn(t),
      },
      t.shown,
    );
    this.checkAborted(ctx);
    t = await this.recheckTarget(t, destRaw, "dest_path");
    let tmp: string | null = null;
    try {
      await this.makeDirs(t);
      tmp = tempNameIn(t.parent);
      await downloadFile(url, tmp, { size, sha256 }, ctx.signal);
      await this.quarantine(tmp);
      this.checkAborted(ctx);
      if (t.existing) {
        await fsp.rename(tmp, t.final);
      } else {
        await fsp.link(tmp, t.final); // fails with EEXIST instead of clobbering a file that appeared meanwhile
        await fsp.rm(tmp, { force: true });
      }
      tmp = null;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      if (errCode(err) === "EEXIST") throw new ToolError("invalid", `${t.shown} already exists. Pass overwrite: true to replace it.`);
      throw fsError(err, t.shown, "change");
    } finally {
      if (tmp) await fsp.rm(tmp, { force: true }).catch(() => undefined);
    }
    return `Saved to ${t.shown} (${humanSize(size)}).`;
  }

  private checkAborted(ctx: ToolContext): void {
    if (ctx.signal.aborted) throw new ToolError("timeout", "The call ran out of time.");
  }
}

async function readFrom(fh: fsp.FileHandle, want: number): Promise<Buffer> {
  const buf = Buffer.alloc(want);
  let got = 0;
  while (got < want) {
    const { bytesRead } = await fh.read(buf, got, want - got, got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  return buf.subarray(0, got);
}

/** Caps converted text at `maxBytes` UTF-8 bytes, with the same truncation note as plain reads. */
export function capText(text: string, maxBytes: number, what: string): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  const cut = trimPartialUtf8(buf.subarray(0, maxBytes)).toString("utf8");
  return `${cut}\n\n[Truncated: showing the first ${maxBytes} of ${buf.length} bytes of ${what}. Pass a larger max_bytes (up to ${READ_MAX_BYTES}) to read more.]`;
}

export function parseMaxBytes(v: unknown): number {
  if (v === undefined || v === null) return READ_DEFAULT_BYTES;
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
    throw new ToolError("invalid", `max_bytes must be a positive integer (max ${READ_MAX_BYTES}).`);
  }
  return Math.min(v, READ_MAX_BYTES);
}

export function parseLimit(v: unknown): number {
  if (v === undefined || v === null) return SEARCH_DEFAULT_LIMIT;
  if (typeof v !== "number" || !Number.isInteger(v) || v <= 0) {
    throw new ToolError("invalid", `limit must be a positive integer (max ${SEARCH_MAX_LIMIT}).`);
  }
  return Math.min(v, SEARCH_MAX_LIMIT);
}

export function formatEntry(ls: Stats, name: string): string {
  const type = ls.isSymbolicLink() ? "link" : ls.isDirectory() ? "dir" : "file";
  const size = type === "dir" ? "-" : String(ls.size);
  // Tabs/newlines in a name would break the line format.
  const safeName = name.replace(/[\t\n\r]/g, " ");
  return `${type}\t${size}\t${ls.mtime.toISOString()}\t${safeName}`;
}

/** Drops a trailing, incomplete UTF-8 sequence (a cut made by truncation). */
export function trimPartialUtf8(buf: Buffer): Buffer {
  const n = buf.length;
  for (let back = 1; back <= Math.min(3, n); back++) {
    const b = buf[n - back]!;
    if ((b & 0xc0) === 0x80) continue; // continuation byte, keep looking for the lead
    const need = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1;
    return need > back ? buf.subarray(0, n - back) : buf;
  }
  return buf;
}

/** UTF-8 text, or null when the bytes look binary (NUL in the first 8 KB, or invalid UTF-8). */
export function decodeText(data: Buffer, truncated: boolean): string | null {
  if (data.subarray(0, BINARY_SNIFF_BYTES).includes(0)) return null;
  const bytes = truncated ? trimPartialUtf8(data) : data;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".rtf": "application/rtf",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".html": "text/html",
  ".htm": "text/html",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".dmg": "application/x-apple-diskimage",
  ".pages": "application/vnd.apple.pages",
  ".numbers": "application/vnd.apple.numbers",
  ".key": "application/vnd.apple.keynote",
};

export function guessMime(p: string): string {
  return MIME[path.extname(p).toLowerCase()] ?? "application/octet-stream";
}

export function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}
