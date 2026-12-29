import { describe, expect, it, vi } from "vitest";
import { buildApproval, elementLabel, MAX_TYPE, PASSWORD_MASK } from "../../src/browser/approval";
import { createBrowserExecutors, lookup, type BrowserBackend } from "../../src/browser/executors";
import { ToolError, type ContentBlock } from "../../src/access/protocol";
import type { ToolApprovalOutcome, ToolApprovalRequest, ToolContext } from "../../src/access/toolContext";
import { createBrowserService } from "../../src/browser";
import { encodeFrame } from "../../src/native-host/framing";
import { AZARIS_PAGE_MESSAGE, type DescribeResult } from "../../src/shared/browser";

const shop: DescribeResult = {
  tab: 42,
  url: "https://admin.shopify.com/store/x",
  origin: "https://admin.shopify.com",
  role: "button",
  name: "Save",
  isPassword: false,
  pin: { backendNodeId: 5, loaderId: "L0", role: "button", name: "Save", isPassword: false },
};

describe("buildApproval", () => {
  it("click: origin — role “name”, always for the origin", () => {
    expect(buildApproval("local_browser_click", shop, { ref: "@e1" })).toEqual({
      action: "Click on a web page",
      summary: "https://admin.shopify.com — Button “Save”",
      always: { class: "browser", scope: "https://admin.shopify.com", label: "on admin.shopify.com" },
    });
  });

  it("type shows the text and offers always for normal fields", () => {
    const r = buildApproval("local_browser_type", { ...shop, role: "textbox", name: "Title" }, { text: "Blue shirt", submit: true });
    expect(r.summary).toBe("https://admin.shopify.com — Text field “Title”");
    expect(r.detail).toBe("Blue shirt\n(then press Enter)");
    expect(r.action).toBe("Type and submit on a web page");
    expect(r.always).toBeDefined();
  });

  it("type into a password field masks the text and never offers always", () => {
    const r = buildApproval("local_browser_type", { ...shop, role: "textbox", name: "Password", isPassword: true }, { text: "hunter2" });
    expect(r.detail).toBe(PASSWORD_MASK);
    expect(JSON.stringify(r)).not.toContain("hunter2");
    expect(r.always).toBeUndefined();
    expect(r.summary).toBe("https://admin.shopify.com — Password field “Password”");
  });

  it("press names the key and the focused element", () => {
    expect(buildApproval("local_browser_press", { ...shop, role: "searchbox", name: "Search" }, { key: "Enter" }).summary).toBe("https://admin.shopify.com — key “Enter” in Search field “Search”");
    expect(buildApproval("local_browser_press", { ...shop, role: "", name: "" }, { key: "Escape" }).summary).toBe("https://admin.shopify.com — key “Escape”");
  });

  it("shows all of a long text, and masks a password's keys one by one", () => {
    const text = "a".repeat(5000) + " and wire $5,000";
    expect(buildApproval("local_browser_type", { ...shop, role: "textbox", name: "Message" }, { text }).detail).toBe(text);
    const key = buildApproval("local_browser_press", { ...shop, role: "textbox", name: "Password", isPassword: true }, { key: "h" });
    expect(key.summary).toBe(`https://admin.shopify.com — key “${PASSWORD_MASK}” in Password field “Password”`);
    expect(key.always).toBeUndefined();
  });

  it("select shows the chosen value", () => {
    const r = buildApproval("local_browser_select", { ...shop, role: "combobox", name: "Country" }, { value: "Canada" });
    expect(r.detail).toBe("Choose “Canada”");
    expect(r.summary).toBe("https://admin.shopify.com — Dropdown “Country”");
  });

  it("labels unnamed elements by role", () => {
    expect(elementLabel({ role: "link", name: "  ", isPassword: false })).toBe("Link");
  });
});

class FakeBackend implements BrowserBackend {
  readonly kind = "extension" as const;
  calls: { tool: string; args: Record<string, unknown> }[] = [];
  tabs = [
    { id: 3, active: false, url: "https://a.example/" },
    { id: 42, active: true, url: shop.url },
  ];
  /** What a page tool answers with (its "url:" line, for a snapshot). */
  answers: Record<string, string> = {};
  constructor(private describe: Omit<DescribeResult, "pin"> & { pin?: DescribeResult["pin"] } = shop) {}
  async call(tool: string, args: Record<string, unknown>): Promise<ContentBlock[]> {
    this.calls.push({ tool, args });
    if (tool === "local_browser_describe") return [{ type: "text", text: JSON.stringify(this.describe) }];
    if (tool === "local_browser_tabs") return [{ type: "text", text: this.tabs.map((t) => `${t.id}\t${t.active ? "active" : ""}\t${t.url}\tTitle`).join("\n") }];
    return [{ type: "text", text: this.answers[tool] ?? `did ${tool}` }];
  }
}

function ctx(outcome: ToolApprovalOutcome): ToolContext & { asked: ToolApprovalRequest[] } {
  const asked: ToolApprovalRequest[] = [];
  return {
    agentId: "a1",
    agentName: "Ava",
    asked,
    approve: async (req) => {
      asked.push(req);
      return outcome;
    },
    signal: new AbortController().signal,
  };
}

describe("browser executors", () => {
  it("reads run without approval", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b);
    const c = ctx("deny");
    await ex.local_browser_snapshot!({ tab: 3, junk: 1 }, c);
    expect(c.asked).toEqual([]);
    expect(b.calls).toEqual([
      { tool: "local_browser_tabs", args: {} },
      { tool: "local_browser_snapshot", args: { tab: 3 } },
    ]);
  });

  it("writes describe, ask, then act pinned to the approved tab, origin and element", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b);
    const c = ctx("allow");
    const out = await ex.local_browser_click!({ ref: "@e4", expect_origin: "https://agent-chosen.test", pin: { backendNodeId: 9 } }, c);
    expect(out).toEqual([{ type: "text", text: "did local_browser_click" }]);
    expect(c.asked[0]!.summary).toBe("https://admin.shopify.com — Button “Save”");
    expect(b.calls).toEqual([
      { tool: "local_browser_tabs", args: {} },
      { tool: "local_browser_describe", args: { tab: 42, ref: "@e4" } },
      { tool: "local_browser_click", args: { ref: "@e4", tab: 42, expect_origin: "https://admin.shopify.com", pin: shop.pin } },
    ]);
  });

  it("deny and timeout become ToolErrors and nothing runs", async () => {
    for (const [outcome, code] of [
      ["deny", "denied"],
      ["timeout", "timeout"],
    ] as const) {
      const b = new FakeBackend();
      const ex = createBrowserExecutors(() => b);
      await expect(ex.local_browser_type!({ ref: "@e1", text: "x" }, ctx(outcome))).rejects.toMatchObject({ code });
      expect(b.calls.map((x) => x.tool)).toEqual(["local_browser_tabs", "local_browser_describe"]);
    }
  });

  it("password fields: masked, no always", async () => {
    const b = new FakeBackend({ ...shop, role: "textbox", name: "Password", isPassword: true });
    const ex = createBrowserExecutors(() => b);
    const c = ctx("allow");
    await ex.local_browser_type!({ ref: "@e2", text: "s3cret" }, c);
    expect(c.asked[0]!.always).toBeUndefined();
    expect(c.asked[0]!.detail).toBe(PASSWORD_MASK);
  });

  it("bad args are refused before the owner is asked", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b);
    const c = ctx("allow");
    await expect(ex.local_browser_click!({ ref: "Save button" }, c)).rejects.toMatchObject({ code: "invalid" });
    await expect(ex.local_browser_open!({ url: "file:///etc/passwd" }, c)).rejects.toMatchObject({ code: "invalid" });
    await expect(ex.local_browser_press!({ key: "Nope" }, c)).rejects.toBeInstanceOf(ToolError);
    expect(c.asked).toEqual([]);
    expect(b.calls).toEqual([]);
  });

  it("press describes the focused element (no ref)", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b);
    await ex.local_browser_press!({ key: "Enter", tab: 42 }, ctx("allow"));
    expect(b.calls[0]).toEqual({ tool: "local_browser_describe", args: { tab: 42 } });
  });
});

describe("the owner decides about what they were shown", () => {
  // An extension from before pins: a snapshot there changes what the approved ref means.
  it("holds the tab while they decide, on an extension that sends no pin", async () => {
    const { pin: _pin, ...old } = shop;
    const b = new FakeBackend(old);
    const ex = createBrowserExecutors(() => b);
    let decide: (o: ToolApprovalOutcome) => void = () => {};
    const waiting = { ...ctx("allow"), approve: () => new Promise<ToolApprovalOutcome>((r) => (decide = r)) };
    const click = ex.local_browser_click!({ ref: "@e4" }, waiting);
    await expect(ex.local_browser_snapshot!({}, ctx("allow"))).rejects.toMatchObject({ code: "denied" });
    await expect(ex.local_browser_navigate!({ url: "https://b.example/", tab: 42 }, ctx("allow"))).rejects.toMatchObject({ code: "denied" });
    await ex.local_browser_snapshot!({ tab: 3 }, ctx("allow")); // another tab
    decide("allow");
    await click;
    expect(b.calls.map((c) => c.tool)).toEqual([
      "local_browser_tabs",
      "local_browser_tabs",
      "local_browser_describe",
      "local_browser_tabs",
      "local_browser_tabs",
      "local_browser_snapshot",
      "local_browser_click",
    ]);
    await ex.local_browser_snapshot!({}, ctx("allow")); // let go
  });

  it("a page still loading in one tab holds up no other tab, with or without pins", async () => {
    const { pin: _pin, ...old } = shop;
    for (const info of [shop, old]) {
      let loaded: () => void = () => {};
      const loading = new Promise<void>((r) => (loaded = r));
      const b = new (class extends FakeBackend {
        override async call(tool: string, args: Record<string, unknown>) {
          const out = await super.call(tool, args);
          if (tool === "local_browser_navigate") await loading;
          return out;
        }
      })(info);
      const ex = createBrowserExecutors(() => b);
      const tools = () => b.calls.map((c) => `${c.tool} ${String(c.args.tab)}`);
      const slow = ex.local_browser_navigate!({ url: "https://b.example/", tab: 3 }, ctx("allow"));
      await expect.poll(tools).toContain("local_browser_navigate 3");
      // The same tab waits for it, and no other tab waits for that.
      const same = ex.local_browser_click!({ ref: "@e1", tab: 3 }, ctx("allow"));
      await ex.local_browser_click!({ ref: "@e4" }, ctx("allow"));
      await ex.local_browser_snapshot!({ tab: 42 }, ctx("allow"));
      expect(tools()).toContain("local_browser_snapshot 42");
      expect(tools()).not.toContain("local_browser_describe 3");
      loaded();
      await slow;
      await same;
      expect(tools()).toContain("local_browser_describe 3");
    }
  });

  it("refuses text too long to read", async () => {
    const b = new FakeBackend();
    await expect(createBrowserExecutors(() => b).local_browser_type!({ ref: "@e1", text: "a".repeat(MAX_TYPE + 1) }, ctx("allow"))).rejects.toMatchObject({ code: "invalid" });
    // Counted as the phone's card does, which would drop the end without a word.
    await expect(createBrowserExecutors(() => b).local_browser_type!({ ref: "@e1", text: "漢".repeat(MAX_TYPE / 2) }, ctx("allow"))).rejects.toMatchObject({ code: "invalid" });
    expect(b.calls).toEqual([]);
  });
});

describe("pages an agent doesn't get without the owner", () => {
  const none = { lookup: async () => [] as string[] };

  it("never Azaris's own: opened, already open, or reached by a redirect", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b, none);
    const c = ctx("allow");
    const refused = { code: "denied", message: AZARIS_PAGE_MESSAGE };
    await expect(ex.local_browser_open!({ url: "https://azaris.ai/app" }, c)).rejects.toMatchObject(refused);
    expect(b.calls).toEqual([]);
    b.tabs[1]!.url = "https://azaris.ai/app/chat";
    await expect(ex.local_browser_screenshot!({}, c)).rejects.toMatchObject(refused);
    expect(b.calls.map((x) => x.tool)).toEqual(["local_browser_tabs"]);
    b.answers.local_browser_open = "Opened tab 9: Azaris\n\nurl: https://azaris.ai/app\ntitle: Azaris";
    await expect(ex.local_browser_open!({ url: "https://short.example/x" }, c)).rejects.toMatchObject(refused);
    const page = new FakeBackend({ ...shop, url: "https://azaris.ai/app", origin: "https://azaris.ai" });
    await expect(createBrowserExecutors(() => page, none).local_browser_click!({ ref: "@e1" }, c)).rejects.toMatchObject(refused);
    expect(c.asked).toEqual([]);
  });

  it("asks once for each address on this Mac or its network", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b, none);
    const no = ctx("deny");
    await expect(ex.local_browser_open!({ url: "http://192.168.1.1/" }, no)).rejects.toMatchObject({ code: "denied" });
    // An "always" for clicks there covers looking, but looking doesn't hand out clicks.
    expect(no.asked[0]).toMatchObject({ action: "Open a page on your network", summary: "http://192.168.1.1", always: { scope: "http://192.168.1.1", offer: false } });
    expect(b.calls).toEqual([]);
    const yes = ctx("allow");
    await ex.local_browser_open!({ url: "http://192.168.1.1/" }, yes);
    await ex.local_browser_navigate!({ url: "http://192.168.1.1/status" }, yes);
    expect(yes.asked).toHaveLength(1);
    // Another agent's answer isn't this one's.
    const other = { ...ctx("allow"), agentId: "a2" };
    await ex.local_browser_open!({ url: "http://192.168.1.1/" }, other);
    expect(other.asked).toHaveLength(1);
  });

  it("sees through a public name for a home address, and a redirect to one", async () => {
    const b = new FakeBackend();
    const ex = createBrowserExecutors(() => b, { lookup: async (h) => (h === "router.example" ? ["93.184.216.34", "192.168.1.1"] : ["93.184.216.34"]) });
    const c = ctx("deny");
    await expect(ex.local_browser_open!({ url: "https://router.example/" }, c)).rejects.toMatchObject({ code: "denied" });
    expect(b.calls).toEqual([]);
    b.answers.local_browser_navigate = "url: http://localhost:8080/admin\ntitle: Admin";
    await expect(ex.local_browser_navigate!({ url: "https://short.example/" }, c)).rejects.toMatchObject({ code: "denied" });
    expect(c.asked[1]).toMatchObject({ action: "Read a page on your network", summary: "http://localhost:8080" });
  });
});

describe("looking up a name", () => {
  it("no address is fine; an answer that never comes isn't", async () => {
    expect(await lookup("gone.example", async () => Promise.reject(new Error("ENOTFOUND")))).toEqual([]);
    await expect(lookup("slow.example", () => new Promise(() => {}), 20)).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("createBrowserService", () => {
  it("answers unsupported with the text when nothing is connected", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "azs-"));
    try {
      const svc = createBrowserService({ userDataDir: dir, log: () => {}, hostName: "ai.example.test", extensionId: "a".repeat(32) }, { home: dir });
      expect(svc.available()).toBe(false);
      await expect(svc.executors.local_browser_tabs!({}, ctx("allow"))).rejects.toMatchObject({
        code: "unsupported",
        message: "Chrome isn't available on this Mac — ask the owner to turn on Agent Chrome in Azaris settings (Google Chrome must be installed).",
      });
      expect(Object.keys(svc.executors).sort()).toHaveLength(11);
      await svc.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("shares Chrome's extension between both sides, until the last one stops", async () => {
    const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { connect } = await import("node:net");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "azs-"));
    const google = path.join(dir, "Library/Application Support/Google/Chrome");
    mkdirSync(google, { recursive: true });
    const common = { log: () => {}, hostName: "ai.example.test", extensionId: "a".repeat(32) };
    try {
      const cloud = createBrowserService({ ...common, userDataDir: dir }, { home: dir });
      const local = createBrowserService({ ...common, userDataDir: path.join(dir, "local-agents"), extensionDir: dir }, { home: dir });
      const heard = { cloud: 0, local: 0 };
      cloud.onChange(() => heard.cloud++);
      local.onChange(() => heard.local++);
      await Promise.all([cloud.installNativeHost(), local.installNativeHost()]);
      const host = JSON.parse(readFileSync(path.join(google, "NativeMessagingHosts/ai.example.test.json"), "utf8")) as { path: string };
      const socket = path.join(dir, "chrome.sock");
      expect(readFileSync(host.path, "utf8")).toContain(socket);
      expect(existsSync(path.join(dir, "local-agents"))).toBe(false);

      await vi.waitFor(() => expect(existsSync(socket)).toBe(true));
      const chrome = connect(socket);
      chrome.on("error", () => {});
      chrome.write(encodeFrame({ type: "hello", extension_version: "1", chrome_version: "1" }));
      await vi.waitFor(() => expect(heard).toEqual({ cloud: 1, local: 1 }));
      expect([cloud.extensionConnected!(), local.extensionConnected!()]).toEqual([true, true]);

      await cloud.stop();
      await cloud.stop();
      expect(local.available()).toBe(true);
      await local.stop();
      expect(existsSync(socket)).toBe(false);
      expect(heard).toEqual({ cloud: 1, local: 1 });
      chrome.destroy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
