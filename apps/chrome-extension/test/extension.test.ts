import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChromeTabHost, GROUP_TITLE } from "../src/chromeHost";
import { BACKOFF_CAP_MS, chromeVersion, NativeConnection, SUPERSEDED_WAIT_MS } from "../src/connection";
import { Router, type ResultMessage } from "../src/router";
import { fakeChrome } from "./fakeChrome";

/** A page the fake debugger serves for every attached tab. */
function servePage(f: ReturnType<typeof fakeChrome>, url = "https://shop.example.com/admin") {
  f.cdpHandlers["Page.getNavigationHistory"] = (tabId) => ({ currentIndex: 0, entries: [{ id: 1, url: f.tabs.get(tabId)?.url === "about:blank" ? url : (f.tabs.get(tabId)?.url ?? url), title: "Admin" }] });
  f.cdpHandlers["Page.getFrameTree"] = () => ({ frameTree: { frame: { id: "main", loaderId: "L" } } });
  f.cdpHandlers["Accessibility.getPartialAXTree"] = () => ({ nodes: [{ nodeId: "2", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 5 }] });
  f.cdpHandlers["Accessibility.getFullAXTree"] = () => ({
    nodes: [
      { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Admin" }, childIds: ["2"] },
      { nodeId: "2", parentId: "1", role: { value: "button" }, name: { value: "Save" }, backendDOMNodeId: 5, childIds: [] },
    ],
  });
  f.cdpHandlers["DOMSnapshot.captureSnapshot"] = () => {
    throw new Error("n/a");
  };
  f.cdpHandlers["Page.navigate"] = (tabId, p) => {
    f.tabs.get(tabId)!.url = p.url;
    setTimeout(() => f.event(tabId, "Page.loadEventFired"), 1);
    return { frameId: "main", loaderId: "L" };
  };
}

function setup() {
  const f = fakeChrome();
  const host = new ChromeTabHost(f.chrome, { idleMs: 50 });
  host.install();
  const posted: ResultMessage[] = [];
  const router = new Router({ host, post: (m) => posted.push(m) });
  servePage(f);
  return { f, host, router, posted };
}

describe("router", () => {
  it("opens a tab in a new Azaris group and returns a snapshot", async () => {
    const { f, router, posted } = setup();
    await router.handle({ id: "r1", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/admin" } });
    expect(posted[0]).toMatchObject({ id: "r1", type: "cdp_result", ok: true });
    const text = (posted[0] as { content: { text: string }[] }).content[0]!.text;
    expect(text).toMatch(/^Opened tab 100: Admin/);
    expect(text).toContain('- button "Save" [@e1]');
    const group = [...f.groups.values()][0]!;
    expect(group).toMatchObject({ title: GROUP_TITLE, color: "purple" });
    expect(f.tabs.get(100)!.groupId).toBe(group.id);
    expect(f.attached.has(100)).toBe(true);
  });

  // Chrome can be running with no window it calls current. tabs.create then
  // fails unless it is given one.
  it("opens a tab when Chrome has no current window", async () => {
    const { f, router, posted } = setup();
    f.state.noCurrentWindow = true;
    await router.handle({ id: "r1", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/admin" } });
    expect(posted[0]).toMatchObject({ id: "r1", type: "cdp_result", ok: true });
    expect(f.windowsMade).toHaveLength(1);
    const group = [...f.groups.values()][0]!;
    expect(group).toMatchObject({ title: GROUP_TITLE, windowId: f.windowsMade[0]!.id });
  });

  it("second open reuses the group; tabs lists only group tabs + an outside count", async () => {
    const { f, router, posted } = setup();
    await f.chrome.tabs.create({ url: "https://mail.example.com/", active: true }); // the owner's own tab (id 100)
    await router.handle({ id: "a", type: "cdp_call", tool: "local_browser_open", args: { url: "https://a.test/" } });
    await router.handle({ id: "b", type: "cdp_call", tool: "local_browser_open", args: { url: "https://b.test/" } });
    expect(f.groups.size).toBe(1);
    await router.handle({ id: "t", type: "cdp_call", tool: "local_browser_tabs", args: {} });
    const text = (posted[2] as { content: { text: string }[] }).content[0]!.text;
    expect(text.split("\n")).toEqual(["101\t\thttps://a.test/\t", "102\tactive\thttps://b.test/\t", "(1 other tab open outside the Azaris group)"]);
  });

  it("refuses tabs outside the group and non-http URLs", async () => {
    const { f, router, posted } = setup();
    const own = await f.chrome.tabs.create({ url: "https://bank.example.com/" });
    await router.handle({ id: "x", type: "cdp_call", tool: "local_browser_snapshot", args: { tab: own.id } });
    expect(posted[0]).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(f.attached.has(own.id!)).toBe(false);
    await router.handle({ id: "y", type: "cdp_call", tool: "local_browser_open", args: { url: "chrome://settings" } });
    expect(posted[1]).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(f.tabs.size).toBe(1);
  });

  it("unknown tools and malformed messages", async () => {
    const { router, posted } = setup();
    await router.handle({ id: "z", type: "cdp_call", tool: "local_browser_eval", args: {} });
    expect(posted[0]).toMatchObject({ ok: false, error: { code: "unsupported" } });
    await router.handle({ type: "cdp_call", tool: "local_browser_tabs" });
    await router.handle("garbage");
    await router.handle({ type: "ping" });
    expect(posted).toHaveLength(1);
  });

  it("the owner cancelling the debugger bar denies the in-flight call and later calls on that tab", async () => {
    const { f, router, posted, host } = setup();
    await router.handle({ id: "o", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/" } });
    // Navigate hangs (no load event) until the owner cancels.
    f.cdpHandlers["Page.navigate"] = (tabId) => {
      setTimeout(() => f.detach(tabId, "canceled_by_user"), 5);
      return { frameId: "main", loaderId: "L2" };
    };
    await router.handle({ id: "n", type: "cdp_call", tool: "local_browser_navigate", args: { url: "https://shop.example.com/b" } });
    expect(posted[1]).toEqual({ id: "n", type: "cdp_result", ok: false, error: { code: "denied", message: "The owner stopped Azaris from controlling this tab." } });
    await router.handle({ id: "s", type: "cdp_call", tool: "local_browser_snapshot", args: {} });
    expect(posted[2]).toMatchObject({ ok: false, error: { code: "denied" } });
    expect(host.stoppedCount()).toBe(1);
    host.clearStopped();
    await router.handle({ id: "s2", type: "cdp_call", tool: "local_browser_snapshot", args: {} });
    expect(posted[3]).toMatchObject({ ok: true });
  });

  it("a command failing because of the detach maps to denied", async () => {
    const { f, router, posted } = setup();
    await router.handle({ id: "o", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/" } });
    f.cdpHandlers["Accessibility.getFullAXTree"] = (tabId) => {
      f.detach(tabId, "canceled_by_user");
      throw new Error("Detached while handling command.");
    };
    await router.handle({ id: "s", type: "cdp_call", tool: "local_browser_snapshot", args: {} });
    expect(posted[1]).toMatchObject({ ok: false, error: { code: "denied", message: "The owner stopped Azaris from controlling this tab." } });
  });

  it("detaches after the idle timeout and reattaches on demand", async () => {
    const { f, router, posted } = setup();
    await router.handle({ id: "o", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/" } });
    expect(f.attached.has(100)).toBe(true);
    await new Promise((r) => setTimeout(r, 120));
    expect(f.attached.has(100)).toBe(false);
    await router.handle({ id: "s", type: "cdp_call", tool: "local_browser_snapshot", args: { tab: 100 } });
    expect(posted[1]).toMatchObject({ ok: true });
    expect(f.attached.has(100)).toBe(true);
  });

  it("reports another debugger already attached", async () => {
    const { f, router, posted } = setup();
    await router.handle({ id: "o", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/" } });
    f.detach(100, "target_closed"); // our session gone...
    f.attached.add(100); // ...and DevTools holds the tab
    await router.handle({ id: "s", type: "cdp_call", tool: "local_browser_snapshot", args: { tab: 100 } });
    expect(posted[1]).toMatchObject({ ok: false, error: { code: "unsupported", message: expect.stringMatching(/Another debugger/) } });
  });

  it("runs calls one at a time", async () => {
    const f = fakeChrome();
    const host = new ChromeTabHost(f.chrome);
    const order: string[] = [];
    const router = new Router({
      host,
      post: () => {},
      run: async (_h, tool) => {
        order.push(`start ${tool}`);
        await new Promise((r) => setTimeout(r, tool === "local_browser_tabs" ? 20 : 1));
        order.push(`end ${tool}`);
        return [];
      },
    });
    await Promise.all([router.handle({ id: "1", type: "cdp_call", tool: "local_browser_tabs", args: {} }), router.handle({ id: "2", type: "cdp_call", tool: "local_browser_snapshot", args: {} })]);
    expect(order).toEqual(["start local_browser_tabs", "end local_browser_tabs", "start local_browser_snapshot", "end local_browser_snapshot"]);
  });

  it("describe returns the element facts the app needs for approval", async () => {
    const { f, router, posted } = setup();
    f.cdpHandlers["DOM.describeNode"] = () => ({ node: { attributes: ["type", "submit"] } });
    await router.handle({ id: "o", type: "cdp_call", tool: "local_browser_open", args: { url: "https://shop.example.com/admin" } });
    await router.handle({ id: "d", type: "cdp_call", tool: "local_browser_describe", args: { ref: "@e1" } });
    expect(JSON.parse((posted[1] as { content: { text: string }[] }).content[0]!.text)).toEqual({
      tab: 100,
      url: "https://shop.example.com/admin",
      origin: "https://shop.example.com",
      role: "button",
      name: "Save",
      isPassword: false,
      pin: { backendNodeId: 5, loaderId: "L", role: "button", name: "Save", isPassword: false },
    });
  });
});

describe("native connection", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends hello, routes messages, and reports connected after the app answers", () => {
    const f = fakeChrome();
    const got: unknown[] = [];
    const conn = new NativeConnection(f.chrome, (m) => got.push(m));
    conn.connect();
    const port = f.ports[0]!;
    expect(port.sent[0]).toMatchObject({ type: "hello", extension_version: "0.1.0" });
    expect(conn.status().connected).toBe(false);
    port.onMessage.fire({ type: "ping" });
    expect(conn.status().connected).toBe(true);
    port.onMessage.fire({ id: "r1", type: "cdp_call", tool: "local_browser_tabs", args: {} });
    expect(got).toEqual([{ type: "ping" }, { id: "r1", type: "cdp_call", tool: "local_browser_tabs", args: {} }]);
    vi.advanceTimersByTime(20_000);
    expect(port.sent.at(-1)).toEqual({ type: "ping" });
  });

  it("reconnects with capped full-jitter backoff when the host exits", () => {
    const f = fakeChrome();
    const conn = new NativeConnection(f.chrome, () => {}, { random: () => 0.999 });
    conn.connect();
    const delays: number[] = [];
    for (let i = 0; i < 9; i++) {
      delays.push(conn.nextDelay());
      f.disconnectPort(f.ports.at(-1)!, "Specified native messaging host not found.");
      expect(conn.status()).toMatchObject({ connected: false, lastError: "Specified native messaging host not found." });
      const before = f.ports.length;
      vi.advanceTimersByTime(BACKOFF_CAP_MS);
      expect(f.ports.length).toBe(before + 1);
    }
    expect(delays.slice(0, 4)).toEqual([999, 1998, 3996, 7992]);
    expect(Math.max(...delays)).toBeLessThanOrEqual(BACKOFF_CAP_MS);
  });

  it("backs off 60 s after being superseded by another extension", () => {
    const f = fakeChrome();
    const conn = new NativeConnection(f.chrome, () => {});
    conn.connect();
    f.ports[0]!.onMessage.fire({ type: "superseded" });
    f.disconnectPort(f.ports[0]!);
    expect(conn.status().superseded).toBe(true);
    vi.advanceTimersByTime(SUPERSEDED_WAIT_MS - 1);
    expect(f.ports.length).toBe(1);
    vi.advanceTimersByTime(1);
    expect(f.ports.length).toBe(2);
  });

  it("ensure() doesn't double-connect", () => {
    const f = fakeChrome();
    const conn = new NativeConnection(f.chrome, () => {});
    conn.ensure();
    conn.ensure();
    expect(f.ports.length).toBe(1);
  });

  it("parses the Chrome version", () => {
    expect(chromeVersion("Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/141.0.7390.54 Safari/537.36")).toBe("141.0.7390.54");
  });
});
