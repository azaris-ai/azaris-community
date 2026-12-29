import { originsFor } from "../../src/access/origins";
import { describe, expect, it } from "vitest";
import {
  AZARIS_PAGE_MESSAGE,
  azarisResolverRules,
  azarisUrlPatterns,
  BrowserError,
  checkAgentUrl,
  formatSnapshot,
  isAzarisUrl,
  isControllableUrl,
  isLocalHost,
  jpegSize,
  normalizeRef,
  PageEngine,
  parseKey,
  protectOrigins,
  runBrowserTool,
  SELECT_FUNCTION,
  type AXNode,
  type TabHost,
} from "../../src/shared/browser";
import { ax, domSnapshot, FakeCdp } from "./fakeCdp";

const noSleep = async () => {};

function page(): AXNode[] {
  return ax("RootWebArea", "Admin", {}, [
    ax("heading", "Products", { props: { level: 1 } }, [ax("StaticText", "Products")]),
    ax("generic", "", { ignored: true }, [
      ax("link", "Home", { backend: 10 }, [ax("StaticText", "Home", {}, [ax("InlineTextBox", "Home")])]),
      ax("button", "Save", { backend: 11 }),
      ax("textbox", "Email", { backend: 12, value: { type: "string", value: "a@b.c" } }),
      ax("textbox", "Password", { backend: 13 }),
      ax("button", "Hidden", { backend: 14, props: { hidden: true } }),
      ax("button", "Zero", { backend: 15 }),
      ax("button", "Disabled", { backend: 16, props: { disabled: true } }),
      ax("checkbox", "Remember me", { backend: 17, props: { checked: "true" } }),
      ax("combobox", "Country", { backend: 18 }),
    ]),
    ax("paragraph", "", {}, [ax("StaticText", "Welcome back")]),
  ]);
}

function pageFacts() {
  return domSnapshot([
    { id: 10, w: 40 },
    { id: 11, w: 40 },
    { id: 12, w: 100 },
    { id: 13, w: 100, attrs: [["type", "password"]] },
    { id: 14, w: 40 },
    { id: 15, w: 0, h: 0 },
    { id: 16, w: 40 },
    { id: 17, w: 10 },
    { id: 18, w: 80 },
  ]);
}

function engineFor(extra: Record<string, (p: unknown) => unknown> = {}) {
  const cdp = new FakeCdp({
    "Accessibility.getFullAXTree": () => ({ nodes: page() }),
    "DOMSnapshot.captureSnapshot": () => pageFacts(),
    ...extra,
  });
  const engine = new PageEngine(cdp, { sleep: noSleep, tabLabel: 7 });
  return { cdp, engine };
}

describe("snapshot", () => {
  it("formats the tree with refs for visible actionable nodes only", async () => {
    const { engine } = engineFor();
    const text = await engine.snapshot();
    expect(text).toBe(
      [
        "url: https://shop.example.com/admin",
        "title: Admin",
        "tab: 7",
        "",
        '- heading "Products" level=1',
        '- link "Home" [@e1]',
        '- button "Save" [@e2]',
        '- textbox "Email" value="a@b.c" [@e3]',
        '- textbox "Password" password [@e4]',
        '- button "Disabled" disabled',
        '- checkbox "Remember me" checked [@e5]',
        '- combobox "Country" [@e6]',
        '- text "Welcome back"',
      ].join("\n"),
    );
    expect(engine.refCount()).toBe(6);
  });

  it("never prints a password field's value", () => {
    const nodes = ax("RootWebArea", "", {}, [ax("textbox", "Password", { backend: 1, value: { type: "string", value: "hunter2" } })]);
    const facts = new Map([[1, { visible: true, isPassword: true }]]);
    const r = formatSnapshot(nodes, { url: "https://x.test/", title: "x", facts });
    expect(r.text).not.toContain("hunter2");
    expect(r.refs.get("e1")?.isPassword).toBe(true);
  });

  it("keeps refs without layout info when DOMSnapshot is unavailable", () => {
    const nodes = ax("RootWebArea", "", {}, [ax("button", "Go", { backend: 1 })]);
    const r = formatSnapshot(nodes, { url: "https://x.test/", title: "x", facts: null });
    expect(r.text).toContain('- button "Go" [@e1]');
  });

  it("caps at 30k characters with a truncation note and no refs past the cap", () => {
    const buttons = Array.from({ length: 2000 }, (_, i) => ax("button", `Button number ${i} with a longish name`, { backend: 100 + i }));
    const nodes = ax("RootWebArea", "", {}, buttons);
    const r = formatSnapshot(nodes, { url: "https://x.test/", title: "x" });
    expect(r.truncated).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(30_000 + 120);
    expect(r.text).toMatch(/snapshot truncated at 30000 characters/);
    const lastRef = [...r.text.matchAll(/\[@(e\d+)\]/g)].pop()![1]!;
    expect(r.refs.size).toBe(Number(lastRef.slice(1)));
  });

  it("indents children under printed parents", () => {
    const nodes = ax("RootWebArea", "", {}, [ax("navigation", "Main", {}, [ax("link", "A", { backend: 1 })])]);
    const r = formatSnapshot(nodes, { url: "https://x.test/", title: "x" });
    expect(r.text).toContain('- navigation "Main"\n  - link "A" [@e1]');
  });

  it("invalidates refs on main-frame navigation only", async () => {
    const { cdp, engine } = engineFor();
    await engine.snapshot();
    cdp.emit("Page.frameNavigated", { frame: { id: "child", parentId: "main" } });
    expect(engine.refCount()).toBe(6);
    cdp.emit("Page.frameNavigated", { frame: { id: "main" } });
    expect(engine.refCount()).toBe(0);
    await expect(engine.click("@e2")).rejects.toThrow(/Unknown ref @e2/);
  });

  it("refuses to snapshot non-http pages", async () => {
    const { cdp, engine } = engineFor();
    cdp.url = "chrome://settings/";
    await expect(engine.snapshot()).rejects.toMatchObject({ code: "unsupported" });
  });
});

describe("actions", () => {
  it("click scrolls into view and clicks the centre", async () => {
    const { cdp, engine } = engineFor({ "DOM.getContentQuads": () => ({ quads: [[10, 20, 50, 20, 50, 40, 10, 40]] }) });
    await engine.snapshot();
    cdp.calls = [];
    await engine.click("@e2");
    expect(cdp.callsOf("DOM.scrollIntoViewIfNeeded")).toEqual([{ backendNodeId: 11 }]);
    const mouse = cdp.callsOf("Input.dispatchMouseEvent");
    expect(mouse.map((m) => m.type)).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(mouse[1]).toMatchObject({ x: 30, y: 30, button: "left", clickCount: 1 });
  });

  it("click falls back to focus + Enter for a zero-size box", async () => {
    const { cdp, engine } = engineFor({
      "DOM.getContentQuads": () => ({ quads: [] }),
      "DOM.getBoxModel": () => ({ model: { content: [0, 0, 0, 0, 0, 0, 0, 0] } }),
    });
    await engine.snapshot();
    cdp.calls = [];
    await engine.click("e2");
    expect(cdp.callsOf("DOM.focus")).toEqual([{ backendNodeId: 11 }]);
    expect(cdp.callsOf("Input.dispatchMouseEvent")).toEqual([]);
    const keys = cdp.callsOf("Input.dispatchKeyEvent");
    expect(keys.map((k) => [k.type, k.key])).toEqual([
      ["keyDown", "Enter"],
      ["keyUp", "Enter"],
    ]);
    expect(keys[0].text).toBe("\r");
  });

  it("click waits for a navigation it started", async () => {
    let fired = false;
    const { cdp, engine } = engineFor({
      "DOM.getContentQuads": () => ({ quads: [[0, 0, 10, 0, 10, 10, 0, 10]] }),
      "Input.dispatchMouseEvent": (p: unknown) => {
        if ((p as { type: string }).type === "mouseReleased") {
          cdp.emit("Page.frameStartedLoading", { frameId: "main" });
          setTimeout(() => {
            fired = true;
            cdp.emit("Page.loadEventFired", {});
          }, 20);
        }
        return {};
      },
    });
    await engine.snapshot();
    await engine.click("@e1");
    expect(fired).toBe(true);
  });

  it("type focuses, clears, inserts text and optionally submits", async () => {
    const { cdp, engine } = engineFor();
    await engine.snapshot();
    cdp.calls = [];
    await engine.type("@e3", "new@example.com", true);
    expect(cdp.methods().filter((m) => m.startsWith("DOM.") || m.startsWith("Input."))).toEqual([
      "DOM.scrollIntoViewIfNeeded",
      "DOM.focus",
      "Input.dispatchKeyEvent", // select all
      "Input.dispatchKeyEvent",
      "Input.dispatchKeyEvent", // backspace
      "Input.dispatchKeyEvent",
      "Input.insertText",
      "Input.dispatchKeyEvent", // enter
      "Input.dispatchKeyEvent",
    ]);
    const keys = cdp.callsOf("Input.dispatchKeyEvent");
    expect(keys[0]).toMatchObject({ type: "rawKeyDown", commands: ["selectAll"] });
    expect(keys[2]).toMatchObject({ key: "Backspace" });
    expect(cdp.callsOf("Input.insertText")).toEqual([{ text: "new@example.com" }]);
    expect(keys[4]).toMatchObject({ type: "keyDown", key: "Enter", text: "\r" });
  });

  it("press maps named keys and modifiers", async () => {
    const { cdp, engine } = engineFor();
    expect(await engine.press("Shift+Tab")).toBe("Shift+Tab");
    const k = cdp.callsOf("Input.dispatchKeyEvent");
    expect(k[0]).toMatchObject({ type: "rawKeyDown", key: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
    expect(k[1]).toMatchObject({ type: "keyUp", key: "Tab" });
    await expect(engine.press("Hyper+x")).rejects.toMatchObject({ code: "invalid" });
  });

  it("select runs only the fixed setter on the resolved node", async () => {
    const { cdp, engine } = engineFor({
      "DOM.resolveNode": () => ({ object: { objectId: "obj-1" } }),
      "Runtime.callFunctionOn": () => ({ result: { value: { ok: true, label: "Canada" } } }),
    });
    await engine.snapshot();
    expect(await engine.select("@e6", "CA")).toBe("Canada");
    expect(cdp.callsOf("DOM.resolveNode")).toEqual([{ backendNodeId: 18 }]);
    const call = cdp.callsOf("Runtime.callFunctionOn")[0];
    expect(call).toMatchObject({ objectId: "obj-1", functionDeclaration: SELECT_FUNCTION, arguments: [{ value: "CA" }], returnByValue: true });
    expect(cdp.methods()).not.toContain("Runtime.evaluate");
    expect(cdp.callsOf("Runtime.releaseObject")).toEqual([{ objectId: "obj-1" }]);
  });

  it("select reports a non-select and missing options", async () => {
    const { engine } = engineFor({
      "DOM.resolveNode": () => ({ object: { objectId: "o" } }),
      "Runtime.callFunctionOn": () => ({ result: { value: { ok: false, reason: "no_option", options: ["Canada", "Mexico"] } } }),
    });
    await engine.snapshot();
    await expect(engine.select("@e6", "XX")).rejects.toThrow(/No option matches "XX". Options: "Canada", "Mexico"/);
  });

  it("scroll dispatches a mouse wheel at the viewport centre", async () => {
    const { cdp, engine } = engineFor({ "Page.getLayoutMetrics": () => ({ cssLayoutViewport: { clientWidth: 1000, clientHeight: 800 } }) });
    await engine.scroll("down", undefined);
    expect(cdp.callsOf("Input.dispatchMouseEvent")).toEqual([{ type: "mouseWheel", x: 500, y: 400, deltaX: 0, deltaY: 640 }]);
    await engine.scroll("up", 100);
    expect(cdp.callsOf("Input.dispatchMouseEvent")[1]).toMatchObject({ deltaY: -100 });
  });

  it("back navigates to the previous history entry", async () => {
    const { cdp, engine } = engineFor({
      "Page.getNavigationHistory": () => ({
        currentIndex: 1,
        entries: [
          { id: 4, url: "https://a.test/", title: "A" },
          { id: 5, url: "https://b.test/", title: "B" },
        ],
      }),
    });
    await engine.back();
    expect(cdp.callsOf("Page.navigateToHistoryEntry")).toEqual([{ entryId: 4 }]);
  });

  it("back returns on a back/forward-cache restore (no load event)", async () => {
    const cdp = new FakeCdp({
      "Page.getNavigationHistory": () => ({
        currentIndex: 1,
        entries: [
          { id: 4, url: "https://a.test/", title: "A" },
          { id: 5, url: "https://b.test/", title: "B" },
        ],
      }),
      "Page.navigateToHistoryEntry": () => {
        cdp.emit("Page.frameStartedLoading", { frameId: "main" });
        setTimeout(() => cdp.emit("Page.frameNavigated", { frame: { id: "main" }, type: "BackForwardCacheRestore" }), 5);
        return {};
      },
    });
    const engine = new PageEngine(cdp, { sleep: noSleep, loadTimeoutMs: 5000 });
    const t = Date.now();
    await engine.back();
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it("describe reports role, name and password-ness via DOM.describeNode", async () => {
    const { engine } = engineFor({
      "DOM.describeNode": (p: unknown) => ({ node: { attributes: (p as { backendNodeId: number }).backendNodeId === 12 ? ["type", "email", "autocomplete", "current-password"] : ["type", "text"] } }),
    });
    await engine.snapshot();
    expect(await engine.describe("@e2")).toEqual({ url: "https://shop.example.com/admin", origin: "https://shop.example.com", role: "button", name: "Save", isPassword: false, pin: { backendNodeId: 11, loaderId: "L0", role: "button", name: "Save", isPassword: false } });
    expect((await engine.describe("@e3")).isPassword).toBe(true); // autocomplete=current-password
    expect((await engine.describe("@e4")).isPassword).toBe(true); // type=password from DOMSnapshot
  });

  it("describe with no ref reports the focused element", async () => {
    const tree = ax("RootWebArea", "x", { props: { focused: true } }, [ax("searchbox", "Search", { backend: 3, props: { focused: true } })]);
    const cdp = new FakeCdp({ "Accessibility.getFullAXTree": () => ({ nodes: tree }), "DOM.describeNode": () => ({ node: { attributes: [] } }) });
    const engine = new PageEngine(cdp, { sleep: noSleep });
    expect(await engine.describe()).toMatchObject({ role: "searchbox", name: "Search", isPassword: false, pin: { backendNodeId: 3 } });
  });

  it("screenshot captures JPEG q80 and rescales on HiDPI", async () => {
    const shots: { scale: number }[] = [];
    const { engine } = engineFor({
      "Page.getLayoutMetrics": () => ({ cssVisualViewport: { clientWidth: 2000, clientHeight: 1000, pageX: 0, pageY: 50 }, cssContentSize: { width: 2000, height: 5000 } }),
      "Page.captureScreenshot": (p: unknown) => {
        const { clip, format, quality } = p as { clip: { width: number; scale: number }; format: string; quality: number };
        expect(format).toBe("jpeg");
        expect(quality).toBe(80);
        shots.push({ scale: clip.scale });
        // Pretend DPR 2: output = width * scale * 2.
        return { data: fakeJpeg(Math.round(clip.width * clip.scale * 2), 100) };
      },
    });
    const r = await engine.screenshot(false);
    expect(r.mimeType).toBe("image/jpeg");
    expect(shots.length).toBe(2);
    expect(shots[0]!.scale).toBeCloseTo(1568 / 2000);
    expect(jpegSize(r.data)!.width).toBeLessThanOrEqual(1568);
  });
});

describe("an approved action (its pin)", () => {
  const approved = { ref: "@e2", expect_origin: "https://shop.example.com" };
  function setup() {
    const names = new Map([[11, "Save"]]);
    const tree = () => page().map((n) => (names.has(n.backendDOMNodeId ?? -1) ? { ...n, name: { type: "computedString", value: names.get(n.backendDOMNodeId!)! } } : n));
    const frame = { id: "main", loaderId: "L0" };
    const made = engineFor({
      "Accessibility.getFullAXTree": () => ({ nodes: tree() }),
      "Page.getFrameTree": () => ({ frameTree: { frame } }),
      "DOM.describeNode": () => ({ node: { attributes: [] } }),
      "DOM.getBoxModel": (p) => {
        const x = (p as { backendNodeId: number }).backendNodeId;
        return { model: { width: 10, height: 10, content: [x - 5, 0, x + 5, 0, x + 5, 10, x - 5, 10] } };
      },
    });
    const host: TabHost = { listTabs: async () => ({ tabs: [], others: 0 }), createTab: async () => 7, defaultTab: async () => 7, engine: async () => made.engine };
    return { ...made, host, names, frame };
  }

  it("lands on the approved element, whatever the ref means by then", async () => {
    const { cdp, engine, host } = setup();
    await engine.snapshot();
    const { pin } = await engine.describe("@e2");
    // The agent's ref now names another button (a free snapshot of a changed page).
    await runBrowserTool(host, "local_browser_click", { ...approved, ref: "@e1", pin });
    expect(cdp.callsOf("Input.dispatchMouseEvent").every((e) => (e as { x: number }).x === 11)).toBe(true);
    expect(cdp.callsOf("Input.dispatchMouseEvent").length).toBeGreaterThan(0);
  });

  it("does nothing once the element says something else, or the page loaded again", async () => {
    for (const change of ["name", "document"] as const) {
      const { cdp, engine, host, names, frame } = setup();
      await engine.snapshot();
      const { pin } = await engine.describe("@e2");
      if (change === "name") names.set(11, "Delete everything");
      else frame.loaderId = "L1";
      await expect(runBrowserTool(host, "local_browser_click", { ...approved, pin })).rejects.toMatchObject({ code: "denied", message: expect.stringContaining("changed") });
      expect(cdp.callsOf("Input.dispatchMouseEvent")).toEqual([]);
    }
  });

  it("presses only while the same field has the focus", async () => {
    let focus = 3;
    const tree = () => [3, 4].flatMap((id) => ax("textbox", `Field ${id}`, { backend: id, props: { focused: focus === id } }));
    const cdp = new FakeCdp({ "Accessibility.getFullAXTree": () => ({ nodes: tree() }), "DOM.describeNode": () => ({ node: { attributes: [] } }) });
    const engine = new PageEngine(cdp, { sleep: noSleep });
    const { pin } = await engine.describe();
    focus = 4;
    await expect(engine.press("a", pin)).rejects.toMatchObject({ code: "denied" });
    expect(cdp.callsOf("Input.dispatchKeyEvent")).toEqual([]);
    focus = 3;
    await engine.press("a", pin);
    expect(cdp.callsOf("Input.dispatchKeyEvent").length).toBeGreaterThan(0);
  });

  it("a focused frame it can't look into counts as a password field", async () => {
    const tree = ax("Iframe", "Sign in", { backend: 8, props: { focused: true } });
    const engine = new PageEngine(new FakeCdp({ "Accessibility.getFullAXTree": () => ({ nodes: tree }) }), { sleep: noSleep });
    expect((await engine.describe()).isPassword).toBe(true);
  });
});

describe("Azaris's own pages", () => {
  it("can't be opened, in any spelling", () => {
    for (const url of ["https://azaris.ai/app", "app.azaris.ai", "https://BETA.azaris.ai./x", `${originsFor("production").api}/api`]) {
      expect(() => checkAgentUrl(url), url).toThrow(/Azaris's own pages/);
    }
    expect(checkAgentUrl("https://notazaris.ai/")).toBe("https://notazaris.ai/");
    expect(checkAgentUrl("https://azaris.ai.example.com/")).toBe("https://azaris.ai.example.com/");
  });

  it("are refused when a tab is already on one", async () => {
    const { cdp, engine } = engineFor();
    cdp.url = "https://azaris.ai/app/chat";
    await expect(engine.snapshot()).rejects.toMatchObject({ code: "denied", message: AZARIS_PAGE_MESSAGE });
    expect(cdp.methods()).not.toContain("Accessibility.getFullAXTree");
  });

  it("include the servers this app was set up with", () => {
    expect(isAzarisUrl("http://cloud.example:3100/app")).toBe(false);
    protectOrigins(["http://cloud.example:3100"]);
    expect(isAzarisUrl("http://cloud.example:3100/app")).toBe(true);
    expect(isAzarisUrl("http://cloud.example:3200/")).toBe(false);
    expect(azarisResolverRules()).toContain("MAP cloud.example:3100 ~NOTFOUND");
    expect(azarisUrlPatterns()).toContain("*://cloud.example:3100/*");
  });

  it("the app's own ports on this Mac aren't pages either", () => {
    for (const url of ["http://127.0.0.1:39223/", "http://localhost:39222/json", "http://[::1]:39224/"]) expect(() => checkAgentUrl(url), url).toThrow(/belongs to Azaris/);
    expect(checkAgentUrl("http://localhost:3000/")).toBe("http://localhost:3000/");
  });
});

describe("which hosts are this Mac's network", () => {
  it("knows private addresses, local names and IPv6", () => {
    for (const h of ["localhost", "a.localhost", "127.8.0.1", "0.0.0.0", "10.0.0.1", "172.16.3.4", "192.168.1.1", "169.254.169.254", "100.64.0.1", "[::1]", "[fe80::1]", "[fd00::1]", "[::ffff:c0a8:101]", "printer", "nas.local"]) expect(isLocalHost(h), h).toBe(true);
    for (const h of ["example.com", "8.8.8.8", "172.32.0.1", "[2606:4700::1111]", "local.example.com"]) expect(isLocalHost(h), h).toBe(false);
  });
});

describe("url guard, refs, keys", () => {
  it("allows only http/https", () => {
    expect(checkAgentUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(checkAgentUrl("example.com")).toBe("https://example.com/");
    for (const bad of ["file:///etc/passwd", "chrome://settings", "chrome-extension://abc/x.html", "javascript:alert(1)", "data:text/html,hi", "", 5]) {
      expect(() => checkAgentUrl(bad)).toThrow(BrowserError);
    }
    expect(isControllableUrl("about:blank")).toBe(true);
    expect(isControllableUrl("chrome://newtab/")).toBe(false);
  });

  it("normalises refs", () => {
    expect(normalizeRef("@e3")).toBe("e3");
    expect(normalizeRef("[@e12]")).toBe("e12");
    expect(normalizeRef("e1")).toBe("e1");
    expect(normalizeRef("3")).toBeNull();
  });

  it("parses keys", () => {
    expect(parseKey("Enter").spec).toMatchObject({ key: "Enter", keyCode: 13, text: "\r" });
    expect(parseKey("ArrowDown").spec.keyCode).toBe(40);
    expect(parseKey("a").spec).toMatchObject({ key: "a", code: "KeyA", text: "a" });
    expect(parseKey("Control+a")).toMatchObject({ modifiers: 2, label: "Control+a" });
    expect(parseKey("Control+a").spec.text).toBeUndefined();
    expect(parseKey("+").spec.key).toBe("+");
    expect(() => parseKey("NotAKey")).toThrow(/Unknown key/);
  });
});

describe("runBrowserTool", () => {
  function host(engine: PageEngine, cdp: FakeCdp): TabHost & { created: number } {
    const h = {
      created: 0,
      listTabs: async () => ({ tabs: [{ id: 7, active: true, url: cdp.url, title: "Admin\tPanel" }], others: 3 }),
      createTab: async () => {
        h.created++;
        return 9;
      },
      defaultTab: async () => 7,
      engine: async () => engine,
    };
    return h;
  }

  it("lists tabs with the outside count", async () => {
    const { cdp, engine } = engineFor();
    const out = await runBrowserTool(host(engine, cdp), "local_browser_tabs", {});
    expect(out).toEqual([{ type: "text", text: "7\tactive\thttps://shop.example.com/admin\tAdmin Panel\n(3 other tabs open outside the Azaris group)" }]);
  });

  it("refuses non-http URLs before opening a tab", async () => {
    const { cdp, engine } = engineFor();
    const h = host(engine, cdp);
    await expect(runBrowserTool(h, "local_browser_open", { url: "file:///etc/passwd" })).rejects.toMatchObject({ code: "invalid" });
    expect(h.created).toBe(0);
  });

  it("open navigates, waits for load and returns tab + snapshot", async () => {
    const { cdp, engine } = engineFor({
      "Page.navigate": () => {
        setTimeout(() => cdp.emit("Page.loadEventFired", {}), 5);
        return { frameId: "main", loaderId: "L1" };
      },
    });
    const out = await runBrowserTool(host(engine, cdp), "local_browser_open", { url: "https://shop.example.com/admin" });
    expect(out[0]).toMatchObject({ type: "text" });
    expect((out[0] as { text: string }).text).toMatch(/^Opened tab 9: Admin\n\nurl: https:\/\/shop.example.com\/admin/);
  });

  it("refuses an action when the page moved off the approved origin", async () => {
    const { cdp, engine } = engineFor();
    await engine.snapshot();
    await expect(runBrowserTool(host(engine, cdp), "local_browser_click", { ref: "@e2", expect_origin: "https://evil.test" })).rejects.toMatchObject({ code: "denied" });
    expect(cdp.callsOf("Input.dispatchMouseEvent")).toEqual([]);
  });

  it("describe returns JSON with the tab", async () => {
    const { cdp, engine } = engineFor({ "DOM.describeNode": () => ({ node: { attributes: [] } }) });
    await engine.snapshot();
    const out = await runBrowserTool(host(engine, cdp), "local_browser_describe", { ref: "@e2" });
    expect(JSON.parse((out[0] as { text: string }).text)).toMatchObject({ tab: 7, url: cdp.url, origin: "https://shop.example.com", role: "button", name: "Save", isPassword: false });
  });
});

/** Minimal JPEG header: SOI + SOF0 with the given size. */
function fakeJpeg(width: number, height: number): string {
  const b = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  return b.toString("base64");
}
