import { describe, expect, it } from "vitest";
import type { DecodedImage } from "../src/executors/images";
import {
  ACCESSIBILITY_OFF,
  alwaysFor,
  pickTarget,
  screenExecutors,
  SCREEN_RECORDING_OFF,
  SELF_REFUSED,
  shotSize,
  toScreenPoint,
  type HelperWindow,
  type ScreenDeps,
} from "../src/executors/screen";
import { ToolError } from "../src/access/protocol";
import type { ToolApprovalOutcome, ToolApprovalRequest, ToolContext } from "../src/access/toolContext";

const SELF = 4242;
const chrome = { pid: 657, name: "Google Chrome", bundle: "com.google.Chrome" };
const notes = { pid: 900, name: "Notes", bundle: "com.apple.Notes" };

const win = (over: Partial<HelperWindow>): HelperWindow => ({ pid: 1, owner: "App", layer: 0, x: 0, y: 0, width: 100, height: 100, ...over });
const chromeWin = win({ pid: chrome.pid, owner: chrome.name, bundle: chrome.bundle, y: 33, width: 1512, height: 874 });
const notesWin = win({ pid: notes.pid, owner: notes.name, bundle: notes.bundle, y: 33, width: 1512, height: 874 });
const dockWin = win({ pid: 701, owner: "Dock", layer: 20, bundle: "com.apple.dock", width: 1512, height: 982 });

describe("screen geometry", () => {
  it("a laptop screen is 1:1; a big one is scaled to 1568", () => {
    expect(shotSize({ width: 1512, height: 982 })).toEqual({ width: 1512, height: 982 });
    expect(shotSize({ width: 2560, height: 1440 })).toEqual({ width: 1568, height: 882 });
    expect(toScreenPoint(100, 200, { width: 1512, height: 982 })).toEqual({ x: 101, y: 201 });
    expect(toScreenPoint(784, 441, { width: 2560, height: 1440 })).toEqual({ x: 1281, y: 721 });
  });

  it("refuses points outside the screenshot", () => {
    for (const [x, y] of [[-1, 0], [0, 982], [1512, 0], [Number.NaN, 1]] as const) {
      expect(() => toScreenPoint(x, y, { width: 1512, height: 982 })).toThrow(/inside the screenshot/);
    }
  });
});

describe("pickTarget", () => {
  it("looks through high overlays and the Dock's screen-sized window", () => {
    const wispr = win({ pid: 59086, owner: "Wispr Flow", layer: 1000, bundle: "com.electron.wispr-flow" });
    expect(pickTarget([wispr, dockWin, chromeWin], SELF, notes)).toEqual({ app: chrome });
  });

  it("refuses when one of our windows is anywhere above the target", () => {
    expect(pickTarget([win({ pid: SELF, layer: 3 }), chromeWin], SELF, chrome)).toEqual({ refused: SELF_REFUSED });
    expect(pickTarget([win({ pid: SELF, layer: 1000 }), chromeWin], SELF, chrome)).toEqual({ refused: SELF_REFUSED });
  });

  it("the menu bar is the frontmost app's; a status item is its owner's", () => {
    const menubar = win({ pid: 400, owner: "Window Server", layer: 24, width: 1512, height: 33 });
    expect(pickTarget([menubar, dockWin], SELF, notes)).toEqual({ app: notes });
    const item = win({ pid: 702, owner: "Control Center", layer: 25, bundle: "com.apple.controlcenter" });
    expect(pickTarget([item, menubar, dockWin], SELF, notes)).toEqual({ app: { pid: 702, name: "Control Center", bundle: "com.apple.controlcenter" } });
    expect(pickTarget([menubar], SELF, { pid: SELF, name: "Azaris" })).toEqual({ refused: SELF_REFUSED });
  });

  it("security prompts are refused; empty space is the Dock or the desktop", () => {
    const prompt = win({ pid: 77, owner: "SecurityAgent", bundle: "com.apple.SecurityAgent" });
    expect(pickTarget([prompt, chromeWin], SELF, chrome)).toMatchObject({ refused: expect.stringMatching(/password or security/) });
    expect(pickTarget([dockWin], SELF, chrome)).toMatchObject({ app: { bundle: "com.apple.dock" } });
    expect(pickTarget([], SELF, chrome)).toMatchObject({ app: { bundle: "com.apple.finder" } });
  });

  it("terminals, settings and password managers never get an always rule", () => {
    expect(alwaysFor(notes)).toEqual({ class: "screen", scope: "com.apple.Notes", label: "to control Notes" });
    expect(alwaysFor({ pid: 1, name: "Terminal", bundle: "com.apple.Terminal" })).toBeUndefined();
    expect(alwaysFor({ pid: 1, name: "System Settings", bundle: "com.apple.systempreferences" })).toBeUndefined();
    expect(alwaysFor({ pid: 1, name: "No bundle" })).toBeUndefined();
    // A keystroke there can send as the owner, like local_mail_send.
    expect(alwaysFor({ pid: 1, name: "Messages", bundle: "com.apple.MobileSMS" })).toBeUndefined();
    expect(alwaysFor({ pid: 1, name: "Mail", bundle: "com.apple.mail" })).toBeUndefined();
  });

  it("browsers, editors and the Finder can get one", () => {
    for (const bundle of ["com.apple.finder", "com.google.Chrome", "com.apple.Safari", "com.microsoft.VSCode"]) {
      expect(alwaysFor({ pid: 1, name: "x", bundle }), bundle).toMatchObject({ class: "screen", scope: bundle });
    }
  });
});

// ---------- executors over a fake helper ----------

interface World {
  accessibility: boolean;
  screenRecording: boolean;
  secureInput: boolean;
  frontmost: typeof chrome | { pid: number; name: string; bundle?: string };
  /** Successive answers to "hit"; the last one repeats. */
  hits: HelperWindow[][];
  focused?: { pid: number; name: string; bundle?: string };
  activateTo?: typeof chrome;
}

function setup(over: Partial<World> = {}, answer: ToolApprovalOutcome = "allow", extra: Partial<ScreenDeps> = {}) {
  const world: World = { accessibility: true, screenRecording: true, secureInput: false, frontmost: chrome, hits: [[chromeWin]], ...over };
  const calls: { cmd: string; args: Record<string, unknown> }[] = [];
  const asks: ToolApprovalRequest[] = [];
  const events: string[] = [];
  let hitN = 0;
  const shot: DecodedImage = {
    width: 3024,
    height: 1964,
    hasAlpha: () => false,
    resize: (w, h) => ({ ...shot, width: w, height: h, toJPEG: () => Buffer.from(`jpeg ${w}x${h}`) }),
    toJPEG: () => Buffer.from("full"),
    toPNG: () => Buffer.from("png"),
  };
  const deps: ScreenDeps = {
    selfPid: SELF,
    sleep: async () => undefined,
    capture: async () => {
      events.push("capture");
      return shot;
    },
    acting: (name) => events.push(`acting ${name}`),
    marker: { show: (x, y) => events.push(`marker ${x},${y}`), hide: () => events.push("marker off") },
    helper: async (cmd, args = {}) => {
      calls.push({ cmd, args });
      switch (cmd) {
        case "info":
          return { screen: { width: 1512, height: 982 }, accessibility: world.accessibility, screenRecording: world.screenRecording, secureInput: world.secureInput, frontmost: world.frontmost, ...(world.focused ? { focused: world.focused } : {}) };
        case "hit": {
          const stack = world.hits[Math.min(hitN++, world.hits.length - 1)];
          return { stack, frontmost: world.frontmost };
        }
        case "apps":
          return {
            apps: [{ ...chrome, active: true, hidden: false }, { ...notes, active: false, hidden: true }],
            windows: [chromeWin, win({ pid: SELF, owner: "Azaris", title: "Settings" })],
          };
        case "activate":
          if (world.activateTo) world.frontmost = world.activateTo;
          return { frontmost: world.frontmost };
        case "resolve":
          if (args.app === "Notes") return { name: "Notes", bundle: "com.apple.Notes", path: "/System/Applications/Notes.app" };
          if (args.app === "Terminal") return { name: "Terminal", bundle: "com.apple.Terminal", path: "/System/Applications/Utilities/Terminal.app" };
          if (args.app === "Odd") return { name: "Odd", bundle: "com.example.odd", path: "/Users/me/Downloads/Odd.app" };
          throw new ToolError("not_found", "no app");
        default:
          return {};
      }
    },
  };
  const ctx: ToolContext = {
    agentId: "a1",
    agentName: "Azaris",
    signal: new AbortController().signal,
    approve: async (req) => {
      asks.push(req);
      events.push("ask");
      return answer;
    },
  };
  return { tools: screenExecutors({ ...deps, ...extra }), ctx, calls, asks, events, world };
}

const cmds = (calls: { cmd: string }[]) => calls.map((c) => c.cmd);

describe("local_screen_screenshot", () => {
  it("returns the main display at point size with how to aim", async () => {
    const { tools, ctx } = setup();
    const out = await tools.local_screen_screenshot!({}, ctx);
    expect(out[0]).toMatchObject({ type: "text", text: expect.stringMatching(/1512×982.*Frontmost app: Google Chrome/s) });
    expect(out[1]).toEqual({ type: "image", mimeType: "image/jpeg", data: Buffer.from("jpeg 1512x982").toString("base64") });
  });

  it("without Screen Recording, says how to fix it", async () => {
    const { tools, ctx, events } = setup({ screenRecording: false });
    await expect(tools.local_screen_screenshot!({}, ctx)).rejects.toMatchObject({ code: "denied", message: SCREEN_RECORDING_OFF });
    expect(events).not.toContain("capture");
  });
});

describe("local_screen_click", () => {
  it("marks the spot, asks with an app rule, re-checks, then clicks in screen points", async () => {
    const { tools, ctx, calls, asks, events } = setup({ hits: [[notesWin]] });
    const out = await tools.local_screen_click!({ x: 100, y: 200 }, ctx);
    expect(asks[0]).toMatchObject({ action: "Click on your screen", summary: "In Notes, at the red circle", always: { class: "screen", scope: "com.apple.Notes" } });
    expect(events.slice(0, 3)).toEqual(["marker 101,201", "ask", "marker off"]);
    expect(cmds(calls)).toEqual(["info", "hit", "info", "hit", "click", "info"]);
    expect(calls.find((c) => c.cmd === "click")!.args).toEqual({ x: 101, y: 201, button: "left", count: 1 });
    expect(out[0]).toMatchObject({ text: expect.stringMatching(/^Clicked in Notes\./) });
  });

  it("gives the front back to the owner's app when the approval took it", async () => {
    const { tools, ctx, calls, world } = setup();
    const approve = ctx.approve;
    ctx.approve = async (r) => {
      world.frontmost = { pid: SELF, name: "Azaris" };
      return approve(r);
    };
    world.activateTo = chrome;
    await tools.local_screen_click!({ x: 100, y: 200 }, ctx);
    expect(cmds(calls)).toEqual(["info", "hit", "info", "activate", "hit", "click", "info"]);
    expect(calls[3]!.args).toEqual({ pid: chrome.pid });
  });

  it("refuses if the spot belongs to another app after the owner answers", async () => {
    const { tools, ctx, calls } = setup({ hits: [[chromeWin], [notesWin]] });
    await expect(tools.local_screen_click!({ x: 10, y: 50 }, ctx)).rejects.toMatchObject({ code: "invalid", message: expect.stringMatching(/screen changed.*Notes/) });
    expect(cmds(calls)).not.toContain("click");
  });

  it("declined → denied, no click; Accessibility off → refused before asking", async () => {
    const a = setup({}, "deny");
    await expect(a.tools.local_screen_click!({ x: 10, y: 50 }, a.ctx)).rejects.toMatchObject({ code: "denied" });
    expect(cmds(a.calls)).not.toContain("click");
    const b = setup({ accessibility: false });
    await expect(b.tools.local_screen_click!({ x: 10, y: 50 }, b.ctx)).rejects.toMatchObject({ message: ACCESSIBILITY_OFF });
    expect(b.asks).toHaveLength(0);
  });

  it("never clicks Azaris's own windows", async () => {
    const { tools, ctx, asks } = setup({ hits: [[win({ pid: SELF, layer: 3 }), chromeWin]] });
    await expect(tools.local_screen_click!({ x: 10, y: 50 }, ctx)).rejects.toMatchObject({ code: "denied", message: SELF_REFUSED });
    expect(asks).toHaveLength(0);
  });

  it("never clicks a notification while an approval waits: it may be the approval's own", async () => {
    const center = win({ pid: 50, owner: "Notification Center", layer: 21, bundle: "com.apple.notificationcenterui" });
    let open = true;
    const t = setup({ hits: [[center, chromeWin]] }, "allow", { approvalOpen: () => open });
    await expect(t.tools.local_screen_click!({ x: 10, y: 50 }, t.ctx)).rejects.toMatchObject({ code: "denied", message: SELF_REFUSED });
    expect(t.asks).toHaveLength(0);
    open = false;
    await t.tools.local_screen_click!({ x: 10, y: 50 }, t.ctx);
    expect(t.asks[0]).toMatchObject({ summary: "In Notification Center, at the red circle" });
  });

  it("right and double clicks", async () => {
    const { tools, ctx, calls, asks } = setup();
    await tools.local_screen_click!({ x: 10, y: 50, double: true }, ctx);
    expect(calls.find((c) => c.cmd === "click")!.args).toMatchObject({ count: 2, button: "left" });
    await tools.local_screen_click!({ x: 10, y: 50, button: "right" }, ctx);
    expect(asks[1]!.action).toBe("Right-click on your screen");
    await expect(tools.local_screen_click!({ x: 10, y: 50, button: "middle" }, ctx)).rejects.toThrow(/button must be one of/);
  });
});

describe("local_screen_type / key", () => {
  it("shows the text, puts the app back in front, types, presses Return", async () => {
    const { tools, ctx, calls, asks } = setup({ frontmost: notes });
    const out = await tools.local_screen_type!({ text: "hello", submit: true }, ctx);
    expect(asks[0]).toMatchObject({ summary: "In Notes, then press Return", detail: "hello", always: { scope: "com.apple.Notes" } });
    expect(cmds(calls)).toEqual(["info", "info", "type", "key", "info"]);
    expect(calls[3]!.args).toEqual({ code: 36 });
    expect(out[0]).toMatchObject({ text: expect.stringMatching(/Typed 5 characters in Notes and pressed Return/) });
  });

  it("re-activates the app when the approval window took focus", async () => {
    const { tools, ctx, calls, world } = setup({ activateTo: chrome });
    const approve = ctx.approve;
    ctx.approve = async (r) => {
      world.frontmost = { pid: SELF, name: "Azaris" };
      return approve(r);
    };
    await tools.local_screen_type!({ text: "x" }, ctx);
    expect(calls.find((c) => c.cmd === "activate")!.args).toEqual({ pid: chrome.pid });
  });

  it("in a password field: masked, no always", async () => {
    const { tools, ctx, asks } = setup({ secureInput: true });
    await tools.local_screen_type!({ text: "hunter2" }, ctx);
    expect(asks[0]).toMatchObject({ detail: "•••••••", summary: "In Google Chrome (a password field)" });
    expect(asks[0]!.always).toBeUndefined();
  });

  it("refuses when Azaris itself is in front", async () => {
    const { tools, ctx } = setup({ frontmost: { pid: SELF, name: "Azaris" } });
    await expect(tools.local_screen_type!({ text: "x" }, ctx)).rejects.toThrow(/Azaris is in front/);
    await expect(tools.local_screen_key!({ keys: "cmd+q" }, ctx)).rejects.toThrow(/Azaris is in front/);
  });

  it("shows every Return and Tab it would type", async () => {
    const { tools, ctx, asks } = setup({ frontmost: notes });
    await tools.local_screen_type!({ text: "ls\nrm -rf x\n\tend" }, ctx);
    expect(asks[0]!.detail).toBe("ls⏎\nrm -rf x⏎\n⇥\tend");
  });

  it("a shortcut that reaches the whole Mac says so", async () => {
    for (const keys of ["cmd+space", "cmd+tab", "ctrl+up", "cmd+shift+4", "cmd+ctrl+q"]) {
      const { tools, ctx, asks } = setup({ frontmost: notes });
      await tools.local_screen_key!({ keys }, ctx);
      expect(asks[0]!.summary, keys).toMatch(/can reach the whole Mac, not only Notes/);
    }
    const { tools, ctx, asks } = setup({ frontmost: notes });
    await tools.local_screen_key!({ keys: "cmd+b" }, ctx);
    expect(asks[0]!.always).toMatchObject({ scope: "com.apple.Notes" });
  });

  it("names the panel that really has the keyboard, and offers always for it, not the app behind", async () => {
    const { tools, ctx, asks, world } = setup({ frontmost: notes });
    world.focused = { pid: 88, name: "Spotlight", bundle: "com.apple.Spotlight" };
    await tools.local_screen_type!({ text: "Terminal", submit: true }, ctx);
    expect(asks[0]).toMatchObject({ summary: "In Spotlight, over Notes, then press Return" });
    expect(asks[0]!.always).toMatchObject({ scope: "com.apple.Spotlight" });
    world.focused = { pid: SELF, name: "Azaris" };
    await expect(tools.local_screen_key!({ keys: "return" }, ctx)).rejects.toMatchObject({ code: "denied" });
    expect(asks).toHaveLength(1);
  });

  it("a lookup that comes back empty on one side of the approval isn't a change", async () => {
    for (const [before, after] of [[notes, undefined], [undefined, notes]] as const) {
      const { tools, ctx, asks, calls, world } = setup({ frontmost: notes, ...(before ? { focused: before } : {}) });
      const approve = ctx.approve;
      ctx.approve = async (r) => {
        if (after) world.focused = after;
        else delete world.focused;
        return approve(r);
      };
      await tools.local_screen_type!({ text: "x" }, ctx);
      expect(asks[0]!.always).toMatchObject({ scope: notes.bundle });
      expect(cmds(calls)).toContain("type");
    }
  });

  it("refuses when the keyboard has moved to another panel, or ours, while the owner decided", async () => {
    const spotlight = { pid: 88, name: "Spotlight", bundle: "com.apple.Spotlight" };
    const ours = { pid: SELF, name: "Azaris" };
    for (const [before, after] of [[undefined, spotlight], [spotlight, undefined], [undefined, ours]] as const) {
      const t = setup({ frontmost: notes, ...(before ? { focused: before } : {}) });
      const approve = t.ctx.approve;
      t.ctx.approve = async (r) => {
        if (after) t.world.focused = after;
        else delete t.world.focused;
        return approve(r);
      };
      for (const go of [() => t.tools.local_screen_type!({ text: "x", submit: true }, t.ctx), () => t.tools.local_screen_key!({ keys: "return" }, t.ctx)]) {
        if (before) t.world.focused = before;
        else delete t.world.focused;
        await expect(go()).rejects.toMatchObject({ code: "invalid", message: expect.stringMatching(/screen changed/) });
      }
      expect(cmds(t.calls)).not.toContain("type");
      expect(cmds(t.calls)).not.toContain("key");
    }
  });

  it("key combos show their symbols", async () => {
    const { tools, ctx, asks, calls } = setup({ frontmost: notes });
    await tools.local_screen_key!({ keys: "cmd+shift+n" }, ctx);
    expect(asks[0]).toMatchObject({ action: "Press keys on your screen", summary: "⇧⌘N in Notes" });
    expect(calls.find((c) => c.cmd === "key")!.args).toEqual({ code: 45, cmd: true, shift: true, alt: false, ctrl: false, fn: false });
  });
});

describe("local_screen_open_app", () => {
  it("resolves, asks, opens the resolved path", async () => {
    const { tools, ctx, calls, asks } = setup();
    await tools.local_screen_open_app!({ app: "Notes" }, ctx);
    expect(asks[0]).toMatchObject({ action: "Open an app", summary: "Notes", always: { scope: "com.apple.Notes" } });
    expect(asks[0]!.detail).toBeUndefined();
    expect(calls.find((c) => c.cmd === "open")!.args).toEqual({ app: "/System/Applications/Notes.app" });
  });

  it("names only; a terminal asks every time; odd locations show their path", async () => {
    const { tools, ctx, asks } = setup();
    await expect(tools.local_screen_open_app!({ app: "/Applications/Calculator.app" }, ctx)).rejects.toThrow(/not a path/);
    await tools.local_screen_open_app!({ app: "Terminal" }, ctx);
    expect(asks[0]!.always).toBeUndefined();
    await tools.local_screen_open_app!({ app: "Odd" }, ctx);
    expect(asks[1]!.detail).toBe("/Users/me/Downloads/Odd.app");
    await expect(tools.local_screen_open_app!({ app: "Nope" }, ctx)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("stepping aside", () => {
  it("every screen tool but the app list steps around our window, and settles it even on failure", async () => {
    const log: string[] = [];
    const stepAside = {
      before: async () => {
        log.push("before");
        return false;
      },
      after: () => void log.push("after"),
    };
    const { tools, ctx } = setup({}, "allow", { stepAside });
    await tools.local_screen_screenshot!({}, ctx);
    await tools.local_screen_apps!({}, ctx);
    await expect(tools.local_screen_click!({ x: -5, y: 0 }, ctx)).rejects.toThrow(/inside the screenshot/);
    expect(log).toEqual(["before", "after", "before", "after"]);
  });

  it("typing from the chat window: after stepping aside, it goes to the app that was behind", async () => {
    const ref: { world?: { frontmost: unknown } } = {};
    const stepAside = {
      before: async () => {
        ref.world!.frontmost = notes;
        return true;
      },
      after: () => undefined,
    };
    const t = setup({ frontmost: { pid: SELF, name: "Azaris" } }, "allow", { stepAside });
    ref.world = t.world;
    await t.tools.local_screen_type!({ text: "hi" }, t.ctx);
    expect(t.asks[0]!.summary).toBe("In Notes");
    expect(t.calls.find((c) => c.cmd === "type")!.args).toEqual({ text: "hi" });
  });

  it("a screenshot that sends our window away shows the banner; one that doesn't, doesn't", async () => {
    let hides = true;
    const stepAside = { before: async () => hides, after: () => undefined };
    const t = setup({}, "allow", { stepAside });
    await t.tools.local_screen_screenshot!({}, t.ctx);
    expect(t.events.filter((e) => e.startsWith("acting"))).toEqual(["acting Azaris"]);
    hides = false;
    await t.tools.local_screen_screenshot!({}, t.ctx);
    expect(t.events.filter((e) => e.startsWith("acting"))).toHaveLength(1);
  });
});

describe("local_screen_scroll / apps", () => {
  it("scrolls without asking, in screen points", async () => {
    const { tools, ctx, calls, asks } = setup();
    await tools.local_screen_scroll!({ x: 10, y: 50, direction: "down", amount: 300 }, ctx);
    expect(asks).toHaveLength(0);
    expect(calls.find((c) => c.cmd === "scroll")!.args).toEqual({ x: 11, y: 51, dx: 0, dy: -300 });
  });

  it("lists apps and windows, never our own", async () => {
    const { tools, ctx } = setup();
    const out = await tools.local_screen_apps!({}, ctx);
    const text = (out[0] as { text: string }).text;
    expect(text).toContain("Frontmost: Google Chrome (com.google.Chrome)");
    expect(text).toContain("Notes\tcom.apple.Notes\thidden");
    expect(text).toContain("Google Chrome\t\t0\t33\t1512\t874");
    expect(text).not.toContain("Azaris");
  });
});
