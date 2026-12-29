// local_browser_* executors. Reads go straight to the backend (the
// extension, or the profile-copy fallback). Writes first ask the backend to
// describe the target element, build the approval text from that, ask the
// owner, then run the action pinned to the approved tab, origin and element.
//
// Azaris's own pages are refused, and a page on this Mac or its network is
// opened or read only once the owner allows it. Both are checked again on
// what a call came back with: a link or a redirect can lead there. The
// extension updates on its own schedule, so nothing here counts on it to.

import { promises as dns } from "node:dns";
import {
  APPROVAL_TOOLS,
  AZARIS_PAGE_MESSAGE,
  BROWSER_TOOLS,
  BrowserError,
  checkAgentUrl,
  DESCRIBE_TOOL,
  isAzarisUrl,
  isLocalHost,
  isOwnPort,
  normalizeRef,
  originOf,
  OWN_PORT_MESSAGE,
  parseKey,
  parseTab,
  type DescribeResult,
  type ElementPin,
} from "../shared/browser";
import { ToolError, type ContentBlock } from "../access/protocol";
import type { ToolContext, ToolExecutor } from "../access/toolContext";
import { validChromeKey } from "./agentChromes";
import { buildApproval, buildLocalPageApproval, enforceOutcome, MAX_TYPE } from "./approval";

export interface BrowserBackend {
  readonly kind: "extension" | "fallback";
  call(tool: string, args: Record<string, unknown>, o: { signal?: AbortSignal; timeoutMs?: number }): Promise<ContentBlock[]>;
}

/**
 * Returns the backend to use now, or throws ToolError("unsupported", …).
 * chromeKey: the calling agent's own Agent Chrome (agentChromes.ts), which
 * the platform names on the calls of an agent this Mac hosts.
 */
export type BackendPicker = (chromeKey?: string) => BrowserBackend;

function asToolError(err: unknown): unknown {
  if (err instanceof BrowserError) return new ToolError(err.code, err.message);
  return err;
}

/** Argument checks that must pass before the owner is asked anything. */
function validate(tool: string, args: Record<string, unknown>): void {
  if (args.tab !== undefined) parseTab(args.tab);
  switch (tool) {
    case "local_browser_open":
    case "local_browser_navigate":
      checkAgentUrl(args.url);
      break;
    case "local_browser_click":
    case "local_browser_type":
    case "local_browser_select":
      if (!normalizeRef(args.ref)) throw new BrowserError("invalid", `ref must look like "@e3" (from local_browser_snapshot).`);
      if (tool === "local_browser_type" && typeof args.text !== "string") throw new BrowserError("invalid", "text must be a string.");
      if (tool === "local_browser_type" && Buffer.byteLength(args.text as string) > MAX_TYPE) throw new BrowserError("invalid", `text is limited to ${MAX_TYPE} bytes a call. Type it in parts.`);
      if (tool === "local_browser_select" && typeof args.value !== "string") throw new BrowserError("invalid", "value must be a string.");
      break;
    case "local_browser_press":
      parseKey(args.key);
      break;
    case "local_browser_scroll":
      if (args.direction !== "up" && args.direction !== "down") throw new BrowserError("invalid", `direction must be "up" or "down".`);
      break;
  }
}

/** Forwards only the args each tool takes (plus the app-controlled pins). */
const ARG_KEYS: Record<string, string[]> = {
  local_browser_tabs: [],
  local_browser_open: ["url"],
  local_browser_navigate: ["url", "tab"],
  local_browser_snapshot: ["tab"],
  local_browser_screenshot: ["tab", "full_page"],
  local_browser_scroll: ["direction", "amount", "tab"],
  local_browser_click: ["ref", "tab"],
  local_browser_type: ["ref", "text", "submit", "tab"],
  local_browser_press: ["key", "tab"],
  local_browser_select: ["ref", "value", "tab"],
  local_browser_back: ["tab"],
};

export function pickArgs(tool: string, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ARG_KEYS[tool] ?? []) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

/** What describe says; pin is missing from an extension that predates it. */
export type Described = Omit<DescribeResult, "pin"> & { pin?: ElementPin };

export function parseDescribe(content: ContentBlock[]): Described {
  const first = content[0];
  if (!first || first.type !== "text") throw new ToolError("internal", "Chrome didn't describe the element.");
  let v: Partial<DescribeResult>;
  try {
    v = JSON.parse(first.text) as Partial<DescribeResult>;
  } catch {
    throw new ToolError("internal", "Chrome sent an unreadable element description.");
  }
  if (typeof v.tab !== "number" || typeof v.origin !== "string") throw new ToolError("internal", "Chrome sent an incomplete element description.");
  if (!v.origin) throw new ToolError("unsupported", "Azaris only acts on http(s) pages.");
  return {
    tab: v.tab,
    url: String(v.url ?? ""),
    origin: v.origin,
    role: String(v.role ?? ""),
    name: String(v.name ?? ""),
    isPassword: v.isPassword === true,
    ...(typeof v.pin === "object" && v.pin !== null ? { pin: v.pin } : {}),
  };
}

const LOOKUP_MS = 8000;

/**
 * Every address a name has now; none when it has none. Throws when the answer
 * takes too long: a name's own server can be slow on purpose.
 */
export async function lookup(host: string, resolve = (h: string) => dns.lookup(h, { all: true }), ms = LOOKUP_MS): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ToolError("timeout", `Couldn't look up ${host} in time. Try again.`)), ms);
  });
  const found = resolve(host).then(
    (all) => all.map((a) => a.address),
    () => [],
  );
  return Promise.race([found, late]).finally(() => clearTimeout(timer));
}

/** One line of local_browser_tabs. */
function parseTabs(content: ContentBlock[]): { id: number; active: boolean; url: string }[] {
  const first = content[0];
  if (first?.type !== "text") return [];
  return first.text.split("\n").flatMap((line) => {
    const m = /^(\d+)\t(active)?\t([^\t]*)\t/.exec(line);
    return m ? [{ id: Number(m[1]), active: m[2] !== undefined, url: m[3]! }] : [];
  });
}

/** The address a snapshot says it's of ("url: …", its first line or the one after "Opened tab N: …"). */
function snapshotUrl(content: ContentBlock[]): string | null {
  const first = content[0];
  if (first?.type !== "text") return null;
  return /^(?:(?:Opened tab \d+: |Selected ).*\n\n)?url: (.*)$/m.exec(first.text)?.[1] ?? null;
}

/**
 * Holds other calls on a tab while the owner decides about it, for an
 * extension from before pins: there, a new snapshot changes what the approved
 * ref points at.
 */
class TabHolds {
  private readonly tabs = new Map<number | undefined, { describing: Promise<unknown>; held: boolean; running: Set<Promise<unknown>> }>();

  private tab(id: number | undefined) {
    let t = this.tabs.get(id);
    if (!t) this.tabs.set(id, (t = { describing: Promise.resolve(), held: false, running: new Set() }));
    return t;
  }

  /** Once what's running on the tab is done; what's sent to it meanwhile waits for this. */
  async describe(id: number | undefined, call: () => Promise<Described>): Promise<{ info: Described; release(): void }> {
    const t = this.tab(id);
    const mine = t.describing.then(async () => {
      await Promise.allSettled(t.running);
      const info = await call();
      if (info.pin) return { info, release: () => {} };
      const on = this.tab(info.tab);
      if (on.held) throw heldError();
      on.held = true;
      return { info, release: () => void (on.held = false) };
    });
    t.describing = mine.catch(() => {});
    return mine;
  }

  /** Any other call, on a tab nothing is being decided about. */
  async run<T>(id: number | undefined, call: () => Promise<T>): Promise<T> {
    const t = this.tab(id);
    await t.describing;
    if (id === undefined ? [...this.tabs.values()].some((o) => o.held) : t.held) throw heldError();
    const running = call();
    t.running.add(running);
    return running.finally(() => t.running.delete(running));
  }
}

const heldError = () => new ToolError("denied", "The owner is deciding about an action on this tab. Wait for their answer, then try again.");

export interface BrowserExecutorDeps {
  /** Tests: the addresses a name has. */
  lookup?: (host: string) => Promise<string[]>;
}

export function createBrowserExecutors(pick: BackendPicker, deps: BrowserExecutorDeps = {}): Record<string, ToolExecutor> {
  const addresses = deps.lookup ?? ((host: string) => lookup(host));
  const holds = new TabHolds();
  /** `<agent>\n<origin>` of the network pages the owner let an agent use, until the app quits. */
  const allowed = new Set<string>();

  /** Refuses Azaris's pages, and asks before a page on this Mac or its network. */
  const guardPage = async (url: string, ctx: ToolContext, tool: string, opening: boolean): Promise<void> => {
    if (isAzarisUrl(url)) throw new ToolError("denied", AZARIS_PAGE_MESSAGE);
    if (isOwnPort(url)) throw new ToolError("denied", OWN_PORT_MESSAGE);
    const origin = originOf(url);
    if (!origin || allowed.has(`${ctx.agentId}\n${origin}`)) return;
    const host = new URL(url).hostname;
    if (!isLocalHost(host) && !(await addresses(host)).some(isLocalHost)) return;
    enforceOutcome(await ctx.approve(buildLocalPageApproval(origin, !opening)), tool, origin);
    if (ctx.signal.aborted) throw new ToolError("timeout", "The call's deadline passed.");
    allowed.add(`${ctx.agentId}\n${origin}`);
  };

  const out: Record<string, ToolExecutor> = {};
  for (const tool of BROWSER_TOOLS) {
    out[tool] = async (rawArgs: Record<string, unknown>, ctx: ToolContext) => {
      try {
        const args = pickArgs(tool, rawArgs);
        validate(tool, args);
        const backend = pick(validChromeKey(rawArgs.chrome) ? rawArgs.chrome : undefined);
        const o = { signal: ctx.signal };
        if (tool === "local_browser_tabs") return await backend.call(tool, args, o);
        const opening = tool === "local_browser_open" || tool === "local_browser_navigate";
        const extension = backend.kind === "extension";
        if (opening) await guardPage(checkAgentUrl(args.url), ctx, tool, true);

        if (!APPROVAL_TOOLS.has(tool)) {
          const run = () => backend.call(tool, args, o);
          if (tool === "local_browser_open") return await checked(await run());
          // Which tab, and what's on it, before anything on it is read.
          const tabs = parseTabs(await backend.call("local_browser_tabs", {}, o));
          const tab = args.tab === undefined ? tabs.find((t) => t.active) : tabs.find((t) => t.id === parseTab(args.tab));
          if (tab) {
            args.tab = tab.id;
            if (!opening) await guardPage(tab.url, ctx, tool, false);
          }
          return await checked(await (extension ? holds.run(parseTab(args.tab), run) : run()));
        }

        // Named even when the agent didn't, so only that tab's calls are waited for.
        if (extension && args.tab === undefined) args.tab = parseTabs(await backend.call("local_browser_tabs", {}, o)).find((t) => t.active)?.id;
        const describe = async () => parseDescribe(await backend.call(DESCRIBE_TOOL, { tab: args.tab, ...(tool === "local_browser_press" ? {} : { ref: args.ref }) }, o));
        const { info, release } = extension ? await holds.describe(parseTab(args.tab), describe) : { info: await describe(), release: () => {} };
        try {
          await guardPage(info.url, ctx, tool, false);
          const outcome = await ctx.approve(buildApproval(tool, info, args));
          enforceOutcome(outcome, tool, info.origin);
          if (ctx.signal.aborted) throw new ToolError("timeout", "The call's deadline passed.");
          // Pin what was approved: a page or element that changed since is refused.
          return await checked(await backend.call(tool, { ...args, tab: info.tab, expect_origin: info.origin, ...(info.pin ? { pin: info.pin } : {}) }, o));
        } finally {
          release();
        }

        /** What came back may be of another page than the one asked about. */
        async function checked(content: ContentBlock[]): Promise<ContentBlock[]> {
          let url = snapshotUrl(content);
          if (url === null && tool === "local_browser_screenshot") {
            // A picture says nothing of where it's from: ask where the tab is now.
            url = parseTabs(await backend.call("local_browser_tabs", {}, o)).find((t) => t.id === args.tab)?.url ?? null;
          }
          if (url !== null) await guardPage(url, ctx, tool, false);
          return content;
        }
      } catch (err) {
        throw asToolError(err);
      }
    };
  }
  return out;
}
