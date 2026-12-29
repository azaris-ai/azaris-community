// Hermes on this Mac, for a Hermes import straight onto it: the
// .hermes folder, the agents in it, and the files of each that go to Azaris.
// The same rules as the migrate script the import dialog hands out for other
// machines: identity, memories, instructions,
// skills and custom integrations only. Settings, keys, sign-ins, chat
// history and logs never leave the Mac, and the server's planner enforces
// the same allowlist whatever arrives.

import { lstatSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { HermesAgentFound } from "../shared/ipc";

/** The script's markers for a Hermes data folder. */
export function looksLikeHermes(dir: string): boolean {
  const file = (p: string) => isKind(path.join(dir, p), "file");
  const folder = (p: string) => isKind(path.join(dir, p), "dir");
  return file("SOUL.md") || folder("memories") || folder("skills") || file("config.yaml");
}

/** ~/.hermes when it holds a Hermes install, else null. */
export function findHermes(home: string): string | null {
  const dir = path.join(home, ".hermes");
  return isKind(dir, "dir") && looksLikeHermes(dir) ? dir : null;
}

function isKind(p: string, kind: "file" | "dir"): boolean {
  try {
    const st = lstatSync(p);
    return kind === "file" ? st.isFile() : st.isDirectory();
  } catch {
    return false;
  }
}

/** Folders never packed: they hold no agent knowledge and can be huge. */
const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv"]);

/** Regular files under dir (no symlinks followed), relative to root. */
function walk(root: string, dir: string, out: string[], keep: (rel: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(path.join(root, dir));
  } catch {
    return;
  }
  for (const name of names.sort()) {
    const rel = dir ? `${dir}/${name}` : name;
    let st;
    try {
      st = lstatSync(path.join(root, rel));
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(root, rel, out, keep);
    } else if (st.isFile() && keep(rel)) {
      out.push(rel);
    }
  }
}

const SKILL_EXT = /\.(md|txt|json|ya?ml)$/i;

/** One tree's core files ("" = the main agent, "profiles/<name>/" = one profile). */
function treeFiles(root: string, prefix: string): string[] {
  const out: string[] = [];
  for (const f of ["SOUL.md", "workspace/AGENTS.md", "workspace/HERMES.md", "workspace/.hermes.md"]) {
    if (isKind(path.join(root, prefix + f), "file")) out.push(prefix + f);
  }
  walk(root, prefix + "memories", out, (rel) => rel.endsWith(".md"));
  walk(root, prefix + "skills", out, (rel) => SKILL_EXT.test(rel));
  walk(root, prefix + "workspace/integrations/custom", out, () => true);
  return out;
}

const KB = 1024;

/** The server's per-file caps (the script's filter_list). */
export function sizeLimit(rel: string): number {
  if (rel.endsWith("memories/MEMORY.md")) return 256 * KB;
  if (rel.endsWith("memories/USER.md")) return 64 * KB;
  if (/(^|\/)(SOUL\.md|workspace\/AGENTS\.md|workspace\/HERMES\.md|workspace\/\.hermes\.md)$/.test(rel)) return 64 * KB;
  return 1024 * KB;
}

export interface PackList {
  files: string[];
  bytes: number;
  /** Files over their cap, left out (the script warns about each). */
  skipped: string[];
}

/** What one transfer packs: "__main__" for the main agent, "profiles/<name>" for a profile. */
export function packList(root: string, source: string): PackList {
  const prefix = source === "__main__" ? "" : `${source.replace(/\/+$/, "")}/`;
  const list: PackList = { files: [], bytes: 0, skipped: [] };
  for (const rel of treeFiles(root, prefix)) {
    let size: number;
    try {
      size = statSync(path.join(root, rel)).size;
    } catch {
      continue;
    }
    if (size > sizeLimit(rel)) {
      list.skipped.push(rel);
      continue;
    }
    list.files.push(rel);
    list.bytes += size;
  }
  return list;
}

const PROFILE_NAME = /^[A-Za-z0-9._-]{1,64}$/;

/** The agents in a Hermes folder, as the import's scan sends them. */
export function scanAgents(root: string): HermesAgentFound[] {
  const agents: HermesAgentFound[] = [agentOf(root, "__main__", "")];
  let names: string[] = [];
  try {
    names = readdirSync(path.join(root, "profiles")).sort();
  } catch {
    // No profiles.
  }
  for (const name of names) {
    if (!PROFILE_NAME.test(name) || !isKind(path.join(root, "profiles", name), "dir")) continue;
    agents.push(agentOf(root, `profiles/${name}`, `profiles/${name}/`));
  }
  return agents;
}

function agentOf(root: string, key: string, prefix: string): HermesAgentFound {
  const files = treeFiles(root, prefix);
  const list = packList(root, key);
  return {
    key,
    // The picker calls a nameless main agent "Main agent".
    name: agentName(root, prefix) || (key === "__main__" ? "" : key.slice("profiles/".length)),
    memories: files.filter((f) => /(^|\/)memories\/.*\.md$/.test(f)).length,
    skills: files.filter((f) => f.endsWith("/SKILL.md")).length,
    bytes: list.bytes,
  };
}

/** The script's name, best source first: "Your name is X." in SOUL.md, then its first H1. */
export function agentName(root: string, prefix: string): string {
  let soul: string;
  try {
    soul = readFileSync(path.join(root, prefix + "SOUL.md"), "utf8");
  } catch {
    return "";
  }
  const lines = soul.split(/\r?\n/);
  let name = "";
  for (const line of lines) {
    const m = /^Your name is ([^.,]*)[.,]/.exec(line);
    if (m?.[1]) {
      name = m[1];
      break;
    }
  }
  if (!name) {
    for (const line of lines) {
      const m = /^# (.*)/.exec(line);
      if (m?.[1]) {
        name = m[1];
        break;
      }
    }
  }
  return name.replace(/["\\]/g, "").slice(0, 80).trim();
}

/**
 * The names (never the values) of config.yaml's gateways, channels and MCP
 * servers, for the reconnect checklist: the script's awk, line for line.
 * config.yaml itself never leaves the Mac (it can hold credentials).
 */
export function integrationNames(root: string): string[] {
  let text: string;
  try {
    text = readFileSync(path.join(root, "config.yaml"), "utf8");
  } catch {
    return [];
  }
  const names = new Set<string>();
  let inSection = false;
  let depth = -1;
  for (const line of text.split(/\r?\n/)) {
    if (/^[^ ]/.test(line)) {
      inSection = /^(gateways|channels|mcp_servers|mcpServers):/.test(line);
      depth = -1;
      continue;
    }
    if (!inSection || !/^ +[A-Za-z0-9_."-]+:/.test(line)) continue;
    const indent = line.search(/[^ ]/);
    if (depth === -1) depth = indent;
    if (indent !== depth) continue;
    const key = line.trim().split(/\s/)[0]!.replace(/:.*/, "").replace(/"/g, "").toLowerCase();
    if (key) names.add(key);
  }
  return [...names].sort().slice(0, 32);
}
