// Closing the tabs agents leave open in the owner's Chrome (agentTabs.ts).

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgentTabs, IDLE_CLOSE_MS, isUse, MAX_PER_AGENT, MAX_PER_MAC, ownerActs, type SeenTab } from "../../src/browser/agentTabs";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const MIN = 60_000;

/** A Chrome with the owner's tab 1, and the agents' tabs over it. */
function setup(file?: string, chrome = { open: [{ targetId: "T1", tabId: 1 }] as SeenTab[], next: 2 }) {
  const s = { now: 1_000_000_000, viewing: new Set<number>(), refuse: false, closed: [] as number[] };
  const tabs: AgentTabs = new AgentTabs({
    list: async () => tabs.seen([...chrome.open]),
    close: async (id) => {
      if (s.refuse) throw new Error("no");
      s.closed.push(id);
      chrome.open = chrome.open.filter((t) => t.tabId !== id);
    },
    viewed: (id) => s.viewing.has(id),
    log: () => {},
    file,
    now: () => s.now,
  });
  const add = (openerTabId?: number): SeenTab => {
    const id = chrome.next++;
    const t = { targetId: `T${id}`, tabId: id, ...(openerTabId ? { openerTabId } : {}) };
    chrome.open.push(t);
    return t;
  };
  const open = async (key: string) => (await tabs.open(key, async () => add())).tabId;
  const ids = () => chrome.open.map((t) => t.tabId);
  return { s, tabs, chrome, add, open, ids };
}

describe("agents' tabs in the owner's Chrome", () => {
  it("closes idle ones, but each agent's last used and never the owner's", async () => {
    const { s, tabs, open, ids } = setup();
    const [a1, a2, b1] = [await open("a"), await open("a"), await open("b")];
    s.now += 10 * MIN;
    tabs.use(a1);
    s.now += IDLE_CLOSE_MS - 10 * MIN - 1;
    await tabs.sweep();
    expect(ids()).toEqual([1, a1, a2, b1]);
    s.now += 1;
    await tabs.sweep();
    expect(ids()).toEqual([1, a1, b1]);
    s.now += 100 * IDLE_CLOSE_MS;
    await tabs.sweep();
    expect(ids()).toEqual([1, a1, b1]);
  });

  it("leaves a tab a live view shows, and one the owner acted on for good", async () => {
    const { s, tabs, open, ids } = setup();
    const [shown, theirs, last] = [await open("a"), await open("a"), await open("a")];
    s.viewing.add(shown);
    tabs.keep(theirs);
    s.now += IDLE_CLOSE_MS;
    tabs.use(last);
    await tabs.sweep();
    expect(ids()).toEqual([1, shown, theirs, last]);
    s.viewing.clear();
    await tabs.sweep();
    expect(ids()).toEqual([1, theirs, last]);
  });

  it("makes room at an agent's limit with its tab used longest ago", async () => {
    const { s, open, ids } = setup();
    const mine: number[] = [];
    for (let i = 0; i < MAX_PER_AGENT; i++) mine.push(await open("a"));
    await expect(open("a")).rejects.toThrow(/already have 8 tabs open.*Target\.closeTarget/);
    expect(ids()).toEqual([1, ...mine]);
    await open("b"); // the others aren't held up
    s.now += MIN;
    const more = await open("a");
    expect(ids()).toEqual([1, ...mine.slice(1), more - 1, more]);
  });

  it("counts tabs still opening, so many at once don't pass the limit", async () => {
    const { open, ids } = setup();
    const r = await Promise.allSettled(Array.from({ length: 12 }, () => open("a")));
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(MAX_PER_AGENT);
    expect(ids()).toHaveLength(MAX_PER_AGENT + 1);
  });

  it("frees the place of an open that failed", async () => {
    const { tabs, open } = setup();
    for (let i = 0; i < 20; i++) await expect(tabs.open("a", () => Promise.reject(new Error("no window")))).rejects.toThrow("no window");
    for (let i = 0; i < MAX_PER_AGENT; i++) await open("a");
  });

  it("limits all agents together, yet gives an agent with none its first", async () => {
    const { s, open, ids } = setup();
    for (let i = 0; i < MAX_PER_MAC; i++) await open(`agent${i % 4}`);
    await expect(open("agent0")).rejects.toThrow(/Agents already have 20/);
    await open("new");
    expect(ids()).toHaveLength(MAX_PER_MAC + 2);
    s.now += 5 * MIN;
    await open("another");
    expect(ids()).toHaveLength(MAX_PER_MAC + 1);
    expect(ids()).toContain(1);
  });

  it("takes popups for the agent's only when it was using their opener", async () => {
    const { s, tabs, add, open, ids } = setup();
    const a = await open("a");
    const popup = add(a).tabId;
    await tabs.sweep();
    s.now += MIN;
    const byHand = add(a).tabId; // the owner's ⌘-click, at the Mac
    const fromOwners = add(1).tabId;
    await tabs.sweep();
    s.now += IDLE_CLOSE_MS;
    tabs.use(a);
    await tabs.sweep();
    expect(s.closed).toEqual([popup]);
    expect(ids()).toEqual([1, a, byHand, fromOwners]);
  });

  it("knows its tabs again after a restart, by Chrome's target ids and not its tab numbers", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "aztabs-"));
    dirs.push(dir);
    const file = path.join(dir, "agent-tabs.json");
    const one = setup(file);
    const old = await one.open("a");
    const last = await one.open("a");
    await one.tabs.stop();
    // The same tabs, numbered anew; the old one's number is the owner's now.
    const two = setup(file, { next: 60, open: [{ targetId: "OWNER", tabId: old }, { targetId: `T${old}`, tabId: 50 }, { targetId: `T${last}`, tabId: 51 }] });
    two.s.now += IDLE_CLOSE_MS;
    await two.tabs.sweep();
    expect(two.s.closed).toEqual([50]);
    expect(two.ids()).toEqual([old, 51]);
    // Chrome gone and back, with everything restored under new ids.
    two.tabs.gone();
    two.chrome.open = [{ targetId: "N1", tabId: 51 }, { targetId: "N2", tabId: 52 }];
    two.s.now += IDLE_CLOSE_MS;
    await two.tabs.sweep();
    expect(two.ids()).toEqual([51, 52]);
  });

  it("goes on when Chrome won't close a tab", async () => {
    const { s, tabs, open } = setup();
    await open("a");
    await open("a");
    s.refuse = true;
    s.now += IDLE_CLOSE_MS;
    await tabs.sweep();
    s.refuse = false;
    await tabs.sweep();
    expect(s.closed).toEqual([2]);
  });

  it("tells use from what every connection sends, and the owner's acts from watching", () => {
    for (const m of ["Page.enable", "Runtime.enable", "Network.enable", "Page.getFrameTree", "Fetch.continueRequest", "Target.setAutoAttach"]) expect(isUse(m), m).toBe(false);
    for (const m of ["Page.navigate", "Runtime.evaluate", "Input.dispatchMouseEvent", "Page.captureScreenshot", "Accessibility.getFullAXTree"]) expect(isUse(m), m).toBe(true);
    expect(ownerActs("Input.dispatchMouseEvent", { type: "mouseMoved" })).toBe(false);
    expect(ownerActs("Input.dispatchMouseEvent", { type: "mousePressed" })).toBe(true);
    expect(ownerActs("Input.insertText", {})).toBe(true);
    for (const m of ["Runtime.evaluate", "Page.captureScreenshot", "Page.startScreencast"]) expect(ownerActs(m, {}), m).toBe(false);
  });
});
