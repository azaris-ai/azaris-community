import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentBrowser, OWNER_ACTIVE_MS } from "../../src/agent-browser/browser";
import { browserFlags } from "../../src/agent-browser/chromium";
import { CdpPeer } from "../../src/browser/cdpPeer";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Chromium, as far as these tests need it. */
class FakeChromium extends CdpPeer {
  pages = new Map<string, string>([["first", "about:blank"]]);
  calls: { method: string; params: any; sessionId?: string }[] = [];
  refuse = false;
  private made = 0;

  protected hangUp() {}
  protected write(raw: string) {
    const { id, method, params, sessionId } = JSON.parse(raw);
    this.calls.push({ method, params, sessionId });
    queueMicrotask(() => {
      this.onMessage(JSON.stringify({ id, result: this.answer(method, params, sessionId) ?? {} }));
      if (method === "Target.closeTarget") this.event("Target.targetDestroyed", { targetId: params.targetId });
      if (method === "Page.navigate" && !this.refuse) this.event("Page.loadEventFired", {}, sessionId);
    });
  }
  event(method: string, params: any, sessionId?: string) {
    this.onMessage(JSON.stringify({ method, params, sessionId }));
  }
  private answer(method: string, params: any, sessionId = ""): any {
    const page = sessionId.replace(/^s-/, "").replace(/-\d+$/, "");
    switch (method) {
      case "Target.getTargets":
        return { targetInfos: [...this.pages].map(([targetId, url]) => ({ targetId, type: "page", url, title: url })) };
      case "Target.createTarget":
        this.pages.set(`t${++this.made}`, params.url);
        return { targetId: `t${this.made}` };
      case "Target.closeTarget":
        this.pages.delete(params.targetId);
        return;
      case "Target.attachToTarget":
        return { sessionId: `s-${params.targetId}-${this.calls.length}` };
      case "Page.navigate":
        if (this.refuse) return { errorText: "net::ERR_ADDRESS_UNREACHABLE" };
        this.pages.set(page, params.url);
        return { loaderId: "L" + this.calls.length };
      case "Page.getFrameTree":
        return { frameTree: { frame: { id: "main", loaderId: "L0" } } };
      case "Page.getNavigationHistory":
        return { currentIndex: 0, entries: [{ id: 1, url: this.pages.get(page), title: "Page" }] };
      case "Accessibility.getFullAXTree":
        return { nodes: [{ nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Page" }, childIds: [] }] };
      case "Storage.getCookies":
        return { cookies: [] };
      case "Runtime.evaluate":
        return { result: { value: "complete" } };
    }
  }
  of = (method: string) => this.calls.filter((c) => c.method === method);
}

let home: string, chromium: FakeChromium, browser: AgentBrowser;
const profile = () => path.join(home, "profile");
const go = new AbortController().signal;
const use = async (tool: string, args = {}) => (await browser.use(tool, args, go)).map((c) => (c.type === "text" ? c.text : c.type)).join("\n");
const until = async (check: () => unknown) => {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(check()).toBeTruthy();
};
async function begin() {
  chromium = new FakeChromium();
  browser = new AgentBrowser(chromium, { profile: profile(), home, log: () => {} });
  await browser.start();
}

beforeEach(async () => {
  home = mkdtempSync(path.join(tmpdir(), "agent-browser-"));
  const { mkdirSync } = await import("node:fs");
  mkdirSync(profile());
  await begin();
});
afterEach(() => {
  chromium.close();
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

it("opens pages in tabs of its own and speaks of its own tools", async () => {
  expect(await use("browser_open", { url: "https://a.example/" })).toContain("a.example");
  expect([...chromium.pages.values()]).toEqual(["https://a.example/"]); // the empty first tab made room
  expect(await use("browser_tabs")).toMatch(/^\d+\tactive\thttps:\/\/a\.example\/\t/);
  await expect(use("browser_snapshot", { tab: 99 })).rejects.toThrow("Use browser_tabs to list tabs.");
  await expect(use("browser_open", { url: "file:///etc/passwd" })).rejects.toThrow();
  chromium.refuse = true;
  await expect(use("browser_open", { url: "https://off.example/" })).rejects.toThrow("Couldn't open");
  expect(chromium.pages.size).toBe(1);
});

it("keeps to a number of tabs the computer can carry", async () => {
  for (let i = 0; i < 8; i++) await use("browser_open", { url: `https://a.example/${i}` });
  await expect(use("browser_open", { url: "https://a.example/more" })).rejects.toThrow("Close some with browser_close");
});

it("opens the same pages the next time", async () => {
  await use("browser_open", { url: "https://a.example/" });
  await use("browser_open", { url: "https://b.example/" });
  await browser.stop();
  expect(JSON.parse(readFileSync(path.join(profile(), "azaris-tabs.json"), "utf8"))).toEqual(["https://b.example/", "https://a.example/"]);
  await begin();
  expect([...chromium.pages.values()]).toEqual(["https://b.example/", "https://a.example/"]);
  // Whatever an agent writes in there, only web pages open.
  await browser.stop();
  writeFileSync(path.join(profile(), "azaris-tabs.json"), '["file:///etc/passwd","chrome://settings",7]');
  await begin();
  expect([...chromium.pages.values()]).toEqual(["about:blank"]);
});

const ask = (type: string, message: string) => chromium.event("Page.javascriptDialogOpening", { type, message }, "s-x-1");
const answered = () => chromium.of("Page.handleJavaScriptDialog").map((c) => c.params);

it("cancels what a page asks and tells the agent", async () => {
  ask("confirm", "Delete all?");
  await until(() => answered().length);
  ask("beforeunload", "");
  await until(() => answered().length > 1);
  expect(answered()).toEqual([{ accept: false }, { accept: true }]);
  const told = await use("browser_tabs");
  expect(told).toContain('The page asked: "Delete all?" It was answered with Cancel. To answer OK, do the same again with accept_dialog: true.');
  expect(await use("browser_tabs")).not.toContain("Delete all?");
});

it("asks the owner while they use it", async () => {
  const shown: any[] = [];
  browser.openView(
    "v",
    (msg) => void shown.push(JSON.parse(msg)),
    () => 0,
  );
  // Only looking doesn't make a question theirs.
  ask("confirm", "One?");
  await until(() => answered().length);
  browser.hear("v", { type: "key", event: "keyDown", key: "x", text: "x" });
  ask("prompt", "Name?");
  await until(() => shown.some((m) => m.type === "dialog"));
  expect(shown.find((m) => m.type === "dialog")).toEqual({ type: "dialog", kind: "prompt", message: "Name?", value: "" });
  browser.hear("v", { type: "dialog", ok: true, text: "Fern" });
  await until(() => answered().length > 1);
  expect(answered()[1]).toEqual({ accept: true, promptText: "Fern" });
  // Long after their last click it is the agent's again, and closing the view is a no.
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + OWNER_ACTIVE_MS + 1000);
  ask("confirm", "Two?");
  await until(() => answered().length > 2);
  expect(answered()[2]).toEqual({ accept: false });
  browser.closeView("v");
});

it("gives a page only files that are there", async () => {
  await use("browser_open", { url: "https://a.example/" });
  await expect(use("browser_upload", { ref: "@e1", paths: ["~/none.pdf"] })).rejects.toThrow("There is no file at ~/none.pdf.");
  await expect(use("browser_upload", { ref: "@e1", paths: [] })).rejects.toThrow("1 to 20 files");
  writeFileSync(path.join(home, "a.pdf"), "x");
  await expect(use("browser_upload", { ref: "button", paths: ["a.pdf"] })).rejects.toThrow("ref must look like");
});

it("tells of a download with the next answer", async () => {
  chromium.event("Browser.downloadWillBegin", { guid: "g", suggestedFilename: "price list.pdf" });
  chromium.event("Browser.downloadProgress", { guid: "g", state: "completed" });
  expect(await use("browser_tabs")).toContain("A file was downloaded: " + path.join(home, "Downloads", "price list.pdf"));
});

it("opens no port, and can't find Azaris", () => {
  const flags = browserFlags("140", "/data/a01/.azaris-browser");
  expect(flags).toContain("--remote-debugging-pipe");
  expect(flags.filter((f) => f.startsWith("--remote-debugging-port"))).toEqual([]);
  expect(flags.some((f) => f.startsWith("--host-resolver-rules=") && f.includes("azaris.ai"))).toBe(true);
});
