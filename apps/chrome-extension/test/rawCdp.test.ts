import { describe, expect, it } from "vitest";
import { ChromeTabHost } from "../src/chromeHost";
import { RawCdp } from "../src/rawCdp";
import { fakeChrome } from "./fakeChrome";

/* eslint-disable @typescript-eslint/no-explicit-any */

function setup() {
  const f = fakeChrome();
  const host = new ChromeTabHost(f.chrome);
  host.install();
  const posted: any[] = [];
  const raw = new RawCdp(f.chrome, host, (m) => posted.push(m));
  raw.install();
  host.setRawHolder((t) => raw.holds(t));
  const call = async (op: string, args: object = {}) => {
    const id = `x${posted.length}-${Math.random()}`;
    await raw.handle({ id, type: "raw", op, ...args });
    const r = posted.find((m) => m.id === id);
    if (!r.ok) throw new Error(r.error.message);
    return r.result;
  };
  return { f, host, raw, posted, call };
}

describe("raw CDP for agents on this Mac", () => {
  it("reloads a tab in the group, and no other", async () => {
    const { f, call } = setup();
    const outside = await f.chrome.tabs.create({ url: "https://bank.example/" });
    const t = await call("create", { url: "https://example.com/" });
    await call("reload", { tabId: t.tabId });
    await expect(call("reload", { tabId: outside.id })).rejects.toThrow(/isn't in the Azaris tab group/);
    expect((f.chrome.tabs as any).reloaded).toEqual([t.tabId]);
  });

  it("sees and drives only the Azaris tab group", async () => {
    const { f, call, posted } = setup();
    const outside = await f.chrome.tabs.create({ url: "https://bank.example/" });
    const t = await call("create", { url: "https://example.com/" });
    expect(t).toMatchObject({ targetId: `T${t.tabId}`, url: "https://example.com/" });
    expect((await call("targets")).targets.map((x: any) => x.tabId)).toEqual([t.tabId]);
    await expect(call("attach", { tabId: outside.id })).rejects.toThrow(/isn't in the Azaris tab group/);
    await call("attach", { tabId: t.tabId });
    expect(f.attached.has(t.tabId)).toBe(true);
    f.cdpHandlers["Runtime.evaluate"] = () => ({ result: { value: 2 } });
    expect(await call("send", { tabId: t.tabId, method: "Runtime.evaluate", params: { expression: "1+1" } })).toEqual({ result: { value: 2 } });
    f.event(t.tabId, "Page.loadEventFired", { timestamp: 1 });
    expect(posted.some((m) => m.type === "raw_event" && m.tabId === t.tabId && m.method === "Page.loadEventFired")).toBe(true);
    f.event(outside.id!, "Page.loadEventFired");
    expect(posted.some((m) => m.type === "raw_event" && m.tabId === outside.id)).toBe(false);
    await call("detach", { tabId: t.tabId });
    expect(f.attached.has(t.tabId)).toBe(false);
  });

  it("says which tab opened a popup, so Desktop can give it to that agent", async () => {
    const { f, call } = setup();
    const a = await call("create", { url: "https://app.example/" });
    const popup = await f.chrome.tabs.create({ windowId: f.tabs.get(a.tabId)!.windowId, url: "https://login.example/" });
    (f.tabs.get(popup.id!) as { openerTabId?: number }).openerTabId = a.tabId;
    await f.chrome.tabs.group({ groupId: f.tabs.get(a.tabId)!.groupId, tabIds: [popup.id!] });
    const targets = (await call("targets")).targets;
    expect(targets.find((t: any) => t.tabId === popup.id)).toMatchObject({ openerTabId: a.tabId, loading: false });
    (f.tabs.get(popup.id!) as { status?: string }).status = "loading";
    expect((await call("targets")).targets.find((t: any) => t.tabId === popup.id).loading).toBe(true);
    expect(targets.find((t: any) => t.tabId === a.tabId).openerTabId).toBeUndefined();
  });

  it("keeps agents' tabs in front of an Azaris window of their own", async () => {
    const { f, call } = setup();
    const mine = await f.chrome.tabs.create({ url: "https://mail.example/", active: true });
    const a = await call("create", { url: "https://a.example/" });
    expect(f.windowsMade).toEqual([{ id: 2, focused: false }]);
    expect(f.tabs.get(a.tabId)).toMatchObject({ windowId: 2, active: true });
    const b = await call("create", { url: "https://b.example/" });
    expect(f.windowsMade).toHaveLength(1);
    expect(f.tabs.get(b.tabId)).toMatchObject({ windowId: 2, active: true });
    expect(f.tabs.get(mine.id!)).toMatchObject({ windowId: 1, active: true });
  });

  it("moves a group the older tools started among the owner's tabs out to its own window", async () => {
    const { f, host, call } = setup();
    await f.chrome.tabs.create({ url: "https://mail.example/" });
    const old = await host.createTab();
    expect(f.tabs.get(old)!.windowId).toBe(1);
    await call("activate", { tabId: old });
    expect(f.tabs.get(old)).toMatchObject({ windowId: 2, active: true });
    expect([...f.tabs.values()].filter((t) => t.windowId === 2).map((t) => t.id)).toEqual([old]); // its blank tab closed
  });

  it("shares a tab with the tool engine instead of attaching twice", async () => {
    const { f, host, call } = setup();
    const t = await call("create", { url: "https://example.com/" });
    await call("attach", { tabId: t.tabId });
    f.cdpHandlers["Page.enable"] = () => ({});
    await host.engine(t.tabId).catch(() => {}); // must not throw "already attached"
    await host.detach(t.tabId); // the engine lets go; raw keeps it
    expect(f.attached.has(t.tabId)).toBe(true);
  });

  it("refuses what Desktop would: files, every site's cookies, Azaris's own pages", async () => {
    const { f, call } = setup();
    const t = await call("create", { url: "https://example.com/" });
    await call("attach", { tabId: t.tabId });
    const sent: string[] = [];
    for (const m of ["Page.navigate", "Network.getAllCookies", "DOM.setFileInputFiles", "Storage.getCookies"]) f.cdpHandlers[m] = () => (sent.push(m), {});
    for (const [method, params] of [
      ["Page.navigate", { url: "file:///etc/passwd" }],
      ["Page.navigate", { url: "https://azaris.ai/app" }],
      ["Network.getAllCookies", {}],
      ["Storage.getCookies", {}],
      ["DOM.setFileInputFiles", { files: ["/Users/x/.ssh/id_rsa"] }],
    ] as const) {
      await expect(call("send", { tabId: t.tabId, method, params }), method).rejects.toThrow();
    }
    expect(sent).toEqual([]);
    await call("send", { tabId: t.tabId, method: "DOM.setFileInputFiles", params: { files: ["/Users/x/Downloads/Azaris/a.pdf"] } });
    expect(sent).toEqual(["DOM.setFileInputFiles"]);
    // The owner's own Azaris tab, even in the group, isn't one of the agents'.
    f.tabs.get(t.tabId)!.url = "https://azaris.ai/app";
    expect((await call("targets")).targets).toEqual([]);
  });

  it("stops everything on Cancel, new tabs too, until the owner allows it again", async () => {
    const { f, host, call } = setup();
    const t = await call("create", { url: "https://example.com/" });
    await call("attach", { tabId: t.tabId });
    f.detach(t.tabId, "canceled_by_user");
    const open = f.tabs.size;
    for (const [op, args] of [["attach", { tabId: t.tabId }], ["create", { url: "https://other.example/" }], ["activate", { tabId: t.tabId }], ["close", { tabId: t.tabId }]] as const) {
      await expect(call(op, args), op).rejects.toThrow(/owner stopped Azaris/);
    }
    expect(f.tabs.size).toBe(open);
    host.clearStopped();
    await call("attach", { tabId: t.tabId });
    expect(f.attached.has(t.tabId)).toBe(true);
  });

  it("reports a detach and a closed tab", async () => {
    const { f, call, posted } = setup();
    const t = await call("create", { url: "https://example.com/" });
    await call("attach", { tabId: t.tabId });
    f.detach(t.tabId, "canceled_by_user");
    expect(posted.some((m) => m.type === "raw_detached" && m.tabId === t.tabId && m.reason === "canceled_by_user")).toBe(true);
    await expect(call("send", { tabId: t.tabId, method: "Page.reload" })).rejects.toThrow(/owner stopped Azaris/);
  });
});
