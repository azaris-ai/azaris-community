// Accessibility snapshot → the text tree. Pure: input is the raw
// Accessibility.getFullAXTree nodes plus per-node layout/attribute facts from
// DOMSnapshot.captureSnapshot; output is text + the ref → node map.

export const SNAPSHOT_CAP = 30_000;
const NAME_CAP = 200;
const VALUE_CAP = 100;

/** Roles the agent can act on; each gets an [@eN] ref. */
export const ACTIONABLE_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "checkbox",
  "radio",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "tab",
  "option",
  "slider",
  "switch",
  "spinbutton",
  "treeitem",
  "PopUpButton",
  "textField",
]);

/** Non-actionable roles worth printing (structure the agent navigates by). */
const STRUCTURAL_ROLES = new Set([
  "heading",
  "img",
  "image",
  "list",
  "listitem",
  "table",
  "row",
  "cell",
  "gridcell",
  "columnheader",
  "rowheader",
  "navigation",
  "main",
  "form",
  "dialog",
  "alertdialog",
  "alert",
  "banner",
  "contentinfo",
  "complementary",
  "search",
  "article",
  "tablist",
  "tabpanel",
  "menu",
  "menubar",
  "listbox",
  "radiogroup",
  "status",
  "group",
  "region",
]);

/** Structural roles that are only printed when they carry a name. */
const NAMED_ONLY = new Set(["group", "region", "form", "list", "table", "img", "image", "article", "status"]);

/** Never printed, and their subtree is skipped (the text is duplicated elsewhere). */
const SKIP_SUBTREE = new Set(["InlineTextBox", "ListMarker"]);

/** Minimal slice of CDP's Accessibility.AXNode we read. */
export interface AXValue {
  type?: string;
  value?: unknown;
}
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: AXValue;
  name?: AXValue;
  value?: AXValue;
  description?: AXValue;
  properties?: { name: string; value: AXValue }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** Facts about a DOM node from DOMSnapshot (keyed by backendNodeId). */
export interface NodeFacts {
  /** false when the node has no layout box or a zero-area one. */
  visible: boolean;
  isPassword: boolean;
}

export interface RefEntry {
  backendNodeId: number;
  role: string;
  name: string;
  isPassword: boolean;
}

export interface FormattedSnapshot {
  text: string;
  refs: Map<string, RefEntry>;
  truncated: boolean;
}

function str(v: AXValue | undefined): string {
  if (!v || v.value === undefined || v.value === null) return "";
  return String(v.value);
}

function prop(n: AXNode, name: string): unknown {
  return n.properties?.find((p) => p.name === name)?.value?.value;
}

function clip(s: string, cap: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > cap ? one.slice(0, cap - 1) + "…" : one;
}

function quote(s: string): string {
  return JSON.stringify(s);
}

/** Flat [name, value, name, value, …] attribute list → password field? */
export function isPasswordAttributes(attrs: readonly string[]): boolean {
  let tag = false;
  for (let i = 0; i + 1 < attrs.length; i += 2) {
    const k = (attrs[i] ?? "").toLowerCase();
    const v = (attrs[i + 1] ?? "").toLowerCase();
    if (k === "type" && v === "password") return true;
    if (k === "autocomplete" && /\b(current-password|new-password|one-time-code)\b/.test(v)) tag = true;
  }
  return tag;
}

export interface FormatOptions {
  url: string;
  title: string;
  /** Printed in the header so the agent can address the tab. */
  tab?: number | string;
  cap?: number;
  /** backendNodeId → facts. Missing map = no layout info (don't filter). */
  facts?: Map<number, NodeFacts> | null;
}

export function formatSnapshot(nodes: readonly AXNode[], opts: FormatOptions): FormattedSnapshot {
  const cap = opts.cap ?? SNAPSHOT_CAP;
  const byId = new Map<string, AXNode>();
  for (const n of nodes) byId.set(n.nodeId, n);
  const root = nodes.find((n) => !n.parentId || !byId.has(n.parentId)) ?? nodes[0];

  const header: string[] = [`url: ${opts.url}`, `title: ${opts.title}`];
  if (opts.tab !== undefined) header.push(`tab: ${opts.tab}`);
  let out = header.join("\n") + "\n\n";
  const refs = new Map<string, RefEntry>();
  let truncated = false;
  let count = 0;

  if (!root) return { text: out + "(empty page)", refs, truncated };

  // Iterative DFS: [node, depth, name of nearest printed ancestor].
  const stack: [AXNode, number, string][] = [[root, 0, ""]];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const [n, depth, parentName] = stack.pop()!;
    if (seen.has(n.nodeId)) continue;
    seen.add(n.nodeId);
    const role = str(n.role);
    if (SKIP_SUBTREE.has(role)) continue;
    if (prop(n, "hidden") === true) continue;

    const name = clip(str(n.name), NAME_CAP);
    const facts = n.backendDOMNodeId !== undefined ? opts.facts?.get(n.backendDOMNodeId) : undefined;
    let line: string | null = null;
    let childDepth = depth;
    let childParentName = parentName;

    if (!n.ignored && role !== "RootWebArea" && role !== "WebArea") {
      if (ACTIONABLE_ROLES.has(role)) {
        const invisible = opts.facts ? !facts || !facts.visible : false;
        const disabled = prop(n, "disabled") === true;
        if (!invisible && n.backendDOMNodeId !== undefined) {
          const isPassword = facts?.isPassword ?? false;
          const bits: string[] = [];
          const value = str(n.value);
          if (value && !isPassword && value !== name) bits.push(`value=${quote(clip(value, VALUE_CAP))}`);
          if (isPassword) bits.push("password");
          for (const p of ["checked", "pressed", "selected", "expanded"]) {
            const v = prop(n, p);
            if (v !== undefined && v !== "false" && v !== false) bits.push(v === true || v === "true" ? p : `${p}=${String(v)}`);
          }
          if (disabled) bits.push("disabled");
          if (prop(n, "focused") === true) bits.push("focused");
          if (disabled) {
            // Disabled controls are shown but get no ref — they can't be acted on.
            line = `- ${role}${name ? " " + quote(name) : ""}${bits.length ? " " + bits.join(" ") : ""}`;
          } else {
            const ref = `e${refs.size + 1}`;
            refs.set(ref, { backendNodeId: n.backendDOMNodeId, role, name, isPassword });
            line = `- ${role}${name ? " " + quote(name) : ""}${bits.length ? " " + bits.join(" ") : ""} [@${ref}]`;
          }
        }
      } else if (role === "StaticText" || role === "text") {
        if (name && name !== parentName) line = `- text ${quote(name)}`;
      } else if (STRUCTURAL_ROLES.has(role) && (name || !NAMED_ONLY.has(role))) {
        const bits: string[] = [];
        const level = prop(n, "level");
        if (role === "heading" && level !== undefined) bits.push(`level=${String(level)}`);
        line = `- ${role}${name ? " " + quote(name) : ""}${bits.length ? " " + bits.join(" ") : ""}`;
      }
    }

    if (line !== null) {
      const full = "  ".repeat(depth) + line + "\n";
      if (out.length + full.length > cap) {
        // Undo the ref this line would have introduced.
        const m = / \[@(e\d+)\]$/.exec(line);
        if (m && m[1]) refs.delete(m[1]);
        truncated = true;
        break;
      }
      out += full;
      count++;
      childDepth = depth + 1;
      childParentName = name;
    }
    const kids = n.childIds ?? [];
    for (let i = kids.length - 1; i >= 0; i--) {
      const c = byId.get(kids[i]!);
      if (c) stack.push([c, childDepth, childParentName]);
    }
  }

  if (count === 0) out += "(no visible content)\n";
  if (truncated) out += `… (snapshot truncated at ${cap} characters; scroll to see more)\n`;
  return { text: out.trimEnd(), refs, truncated };
}

/** Shape of DOMSnapshot.captureSnapshot we read. */
export interface DomSnapshotResult {
  documents?: {
    nodes?: { backendNodeId?: number[]; attributes?: number[][]; nodeName?: number[] };
    layout?: { nodeIndex?: number[]; bounds?: number[][] };
  }[];
  strings?: string[];
}

/** Builds backendNodeId → facts for the main document. Null if the result is unusable. */
export function nodeFactsFromDomSnapshot(snap: DomSnapshotResult): Map<number, NodeFacts> | null {
  const doc = snap.documents?.[0];
  const strings = snap.strings ?? [];
  const ids = doc?.nodes?.backendNodeId;
  if (!doc || !ids) return null;
  const facts = new Map<number, NodeFacts>();
  const attrs = doc.nodes?.attributes ?? [];
  for (let i = 0; i < ids.length; i++) {
    const a = attrs[i] ?? [];
    const flat = a.map((idx) => strings[idx] ?? "");
    facts.set(ids[i]!, { visible: false, isPassword: isPasswordAttributes(flat) });
  }
  const nodeIndex = doc.layout?.nodeIndex ?? [];
  const bounds = doc.layout?.bounds ?? [];
  for (let j = 0; j < nodeIndex.length; j++) {
    const id = ids[nodeIndex[j]!];
    const b = bounds[j];
    if (id === undefined || !b) continue;
    const f = facts.get(id);
    if (f && (b[2] ?? 0) > 0 && (b[3] ?? 0) > 0) f.visible = true;
  }
  // Other documents (same-process iframes) are marked visible if laid out, so
  // refs inside them aren't dropped by the zero-size filter.
  for (const other of snap.documents?.slice(1) ?? []) {
    const oids = other.nodes?.backendNodeId ?? [];
    const oi = other.layout?.nodeIndex ?? [];
    const ob = other.layout?.bounds ?? [];
    for (let j = 0; j < oi.length; j++) {
      const id = oids[oi[j]!];
      const b = ob[j];
      if (id !== undefined && b && (b[2] ?? 0) > 0 && (b[3] ?? 0) > 0) facts.set(id, { visible: true, isPassword: false });
    }
  }
  return facts;
}

/** Parses "@e3", "e3", "[@e3]" → "e3". */
export function normalizeRef(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^\[?@?(e\d+)\]?$/.exec(raw.trim());
  return m ? m[1]! : null;
}
