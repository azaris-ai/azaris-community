// local_browser_* tool semantics over a TabHost. The extension's
// TabHost is the "Azaris" tab group via chrome.tabs + chrome.debugger; the
// fallback's is the page targets of a Chrome launched on a profile copy.

import { BrowserError, type BrowserContent } from "./cdp";
import type { ElementInfo, ElementPin, PageEngine } from "./engine";
import { checkAgentUrl, originOf } from "./url";

export type TabId = number;

export interface TabSummary {
  id: TabId;
  active: boolean;
  url: string;
  title: string;
}

export interface TabHost {
  /** Tabs Azaris may drive, plus how many other tabs are open. */
  listTabs(): Promise<{ tabs: TabSummary[]; others: number }>;
  /** A new about:blank tab Azaris may drive; returns its id. */
  createTab(): Promise<TabId>;
  /** The tab to use when `tab` is omitted. Throws not_found when there is none. */
  defaultTab(): Promise<TabId>;
  /** Attached engine for a tab Azaris may drive (throws not_found / denied otherwise). */
  engine(tab: TabId): Promise<PageEngine>;
}

export const BROWSER_TOOLS = [
  "local_browser_tabs",
  "local_browser_open",
  "local_browser_navigate",
  "local_browser_snapshot",
  "local_browser_screenshot",
  "local_browser_scroll",
  "local_browser_click",
  "local_browser_type",
  "local_browser_press",
  "local_browser_select",
  "local_browser_back",
] as const;
export type BrowserTool = (typeof BROWSER_TOOLS)[number];

/** Tools that ask the owner first. */
export const APPROVAL_TOOLS: ReadonlySet<string> = new Set(["local_browser_click", "local_browser_type", "local_browser_press", "local_browser_select"]);

/**
 * Internal (never in hello capabilities): element facts the app needs to
 * build the approval text before the action runs. Returns one text block of
 * JSON: {tab, url, origin, role, name, isPassword, pin}. The app hands the
 * pin back with the approved action.
 */
export const DESCRIBE_TOOL = "local_browser_describe";

export const ALL_HANDLED_TOOLS: ReadonlySet<string> = new Set<string>([...BROWSER_TOOLS, DESCRIBE_TOOL]);

export interface DescribeResult extends ElementInfo {
  tab: TabId;
}

function text(t: string): BrowserContent[] {
  return [{ type: "text", text: t }];
}

export function parseTab(raw: unknown): TabId | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (!Number.isSafeInteger(n) || n < 0) throw new BrowserError("invalid", `tab must be a tab id from local_browser_tabs (got ${JSON.stringify(raw)}).`);
  return n;
}

function requireString(args: Record<string, unknown>, key: string, allowEmpty = false): string {
  const v = args[key];
  if (typeof v !== "string" || (!allowEmpty && v === "")) throw new BrowserError("invalid", `${key} must be a${allowEmpty ? "" : " non-empty"} string.`);
  return v;
}

function clean(s: string): string {
  return s.replace(/[\t\n\r]+/g, " ");
}

/**
 * The app passes expect_origin = the origin the owner approved; if the page
 * moved to another site in between, refuse rather than act on the wrong site.
 */
async function checkExpectedOrigin(engine: PageEngine, args: Record<string, unknown>): Promise<void> {
  const want = args.expect_origin;
  if (typeof want !== "string") return;
  const { url } = await engine.location();
  if (originOf(url) !== want) {
    throw new BrowserError("denied", `The page changed to ${originOf(url) || url} after the owner approved an action on ${want}. Take a new snapshot and try again.`);
  }
}

/** The approved element, from the app (never the agent: executors.ts pickArgs). */
function pinned(args: Record<string, unknown>): ElementPin | undefined {
  return typeof args.pin === "object" && args.pin !== null ? (args.pin as ElementPin) : undefined;
}

export async function runBrowserTool(host: TabHost, tool: string, args: Record<string, unknown>): Promise<BrowserContent[]> {
  switch (tool) {
    case "local_browser_tabs": {
      const { tabs, others } = await host.listTabs();
      const lines = tabs.map((t) => `${t.id}\t${t.active ? "active" : ""}\t${clean(t.url)}\t${clean(t.title)}`);
      if (lines.length === 0) lines.push("(no tabs in the Azaris group — use local_browser_open)");
      lines.push(`(${others} other tab${others === 1 ? "" : "s"} open outside the Azaris group)`);
      return text(lines.join("\n"));
    }
    case "local_browser_open": {
      const url = checkAgentUrl(args.url);
      const tab = await host.createTab();
      const engine = await host.engine(tab);
      await engine.navigate(url);
      const snap = await engine.snapshot();
      const { title } = await engine.location();
      return text(`Opened tab ${tab}: ${clean(title)}\n\n${snap}`);
    }
    case "local_browser_navigate": {
      const url = checkAgentUrl(args.url);
      const tab = parseTab(args.tab) ?? (await host.defaultTab());
      const engine = await host.engine(tab);
      await engine.navigate(url);
      return text(await engine.snapshot());
    }
    case "local_browser_snapshot": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      return text(await engine.snapshot());
    }
    case "local_browser_screenshot": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      const shot = await engine.screenshot(args.full_page === true);
      return [{ type: "image", data: shot.data, mimeType: shot.mimeType }];
    }
    case "local_browser_scroll": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await engine.scroll(args.direction, args.amount);
      return text(await engine.snapshot());
    }
    case "local_browser_back": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await engine.back();
      return text(await engine.snapshot());
    }
    case "local_browser_click": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await checkExpectedOrigin(engine, args);
      await engine.click(args.ref, pinned(args));
      return text(await engine.snapshot());
    }
    case "local_browser_type": {
      const t = requireString(args, "text", true);
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await checkExpectedOrigin(engine, args);
      await engine.type(args.ref, t, args.submit === true, pinned(args));
      return text(await engine.snapshot());
    }
    case "local_browser_press": {
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await checkExpectedOrigin(engine, args);
      await engine.press(args.key, pinned(args));
      return text(await engine.snapshot());
    }
    case "local_browser_select": {
      const value = requireString(args, "value", true);
      const engine = await host.engine(parseTab(args.tab) ?? (await host.defaultTab()));
      await checkExpectedOrigin(engine, args);
      const label = await engine.select(args.ref, value, pinned(args));
      return text(`Selected ${JSON.stringify(label)}.\n\n${await engine.snapshot()}`);
    }
    case DESCRIBE_TOOL: {
      const tab = parseTab(args.tab) ?? (await host.defaultTab());
      const engine = await host.engine(tab);
      const info = await engine.describe(args.ref);
      const out: DescribeResult = { tab, ...info };
      return text(JSON.stringify(out));
    }
    default:
      throw new BrowserError("unsupported", `Unknown browser tool ${tool}.`);
  }
}
