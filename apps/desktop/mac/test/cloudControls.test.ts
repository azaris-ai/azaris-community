import { describe, expect, it, vi } from "vitest";
import { createRuleStore } from "../src/access/approvals";
import { allOff } from "../src/access/settings";
import type { SettingsPatch, SettingsView } from "../src/shared/ipc";

vi.mock("electron", () => ({ desktopCapturer: {}, Notification: class {}, shell: {}, systemPreferences: {}, nativeImage: {}, app: {} }));
import { macHandlers, type MacControls } from "../src/app/cloudControls";

function setup(yes: boolean, over: Partial<MacControls> = {}) {
  const asked: string[] = [];
  const applied: SettingsPatch[] = [];
  const rules = createRuleStore([], () => undefined);
  const controls: MacControls = {
    view: () => ({}) as SettingsView,
    switches: () => ({ ...allOff(), paused: false }),
    rules: () => rules,
    apply: (p) => applied.push(p),
    addFolder: vi.fn(async () => undefined),
    removeFolder: vi.fn(),
    reimportChrome: vi.fn(async () => undefined),
    pairedTo: () => null,
    connecting: () => false,
    pairProof: (id: string) => (id === "mine" ? "signed" : null),
    connect: vi.fn(),
    activity: () => [],
    startGuide: vi.fn(),
    addChromeExtension: vi.fn(async () => true),
    confirm: async (message) => {
      asked.push(message);
      return yes;
    },
    ...over,
  };
  const handlers = macHandlers(controls);
  return { asked, applied, rules, controls, call: (name: string, ...args: unknown[]) => handlers[`web-mac:${name}`]!(...args) };
}

describe("what the Cloud page can change on this Mac", () => {
  it("asks on the Mac before anything widens, and drops the whole change on a no", async () => {
    const no = setup(false);
    await no.call("update", { terminal: true, readFiles: false });
    expect(no.asked).toHaveLength(1);
    expect(no.applied).toEqual([]);
    const yes = setup(true);
    await yes.call("update", { terminal: true });
    expect(yes.applied).toEqual([{ terminal: true }]);
  });

  it("a pause while a question is open isn't undone by its answer", async () => {
    let paused = false;
    const answers = [true, false];
    const asked: string[] = [];
    const s = setup(true, {
      switches: () => ({ ...allOff(), paused }),
      confirm: async (message) => {
        asked.push(message);
        paused = true; // from the menu
        return answers.shift()!;
      },
    });
    await s.call("update", { terminal: true, paused: false });
    expect(asked).toEqual([expect.stringContaining("Terminal"), "Resume your agents on this Mac?"]);
    expect(s.applied).toEqual([]);
  });

  it("ignores what isn't a change", async () => {
    const s = setup(true);
    for (const junk of [null, "on", 7, [], { roots: ["/"] }, { terminal: "yes" }]) await s.call("update", junk);
    await s.call("remove-folder", { path: "/" });
    await s.call("revoke-rule", 4);
    await s.call("open-permission", "constructor");
    await s.call("set-auto-send", "", "Cedar", true);
    await s.call("set-auto-send", "a1", "Cedar", "yes");
    expect([s.applied.filter((p) => Object.keys(p).length > 0), s.asked]).toEqual([[], []]);
    expect(s.controls.removeFolder).not.toHaveBeenCalled();
    expect(s.controls.startGuide).not.toHaveBeenCalled();
    expect(s.rules.list()).toEqual([]);
  });

  it("lets an agent text without asking only after a yes, and stops it at once", async () => {
    const no = setup(false);
    await no.call("set-auto-send", "a1", "Cedar", true);
    expect(no.rules.list()).toEqual([]);
    const s = setup(true);
    await s.call("set-auto-send", "a1", "Cedar", true);
    await s.call("set-auto-send", "a1", "Cedar", true);
    expect(s.rules.list()).toHaveLength(1);
    expect(s.asked).toHaveLength(1);
    await s.call("set-auto-send", "a1", "Cedar", false);
    expect(s.rules.list()).toEqual([]);
    expect(s.asked).toHaveLength(1);
  });

  it("asks before replacing a connection, and not before making the first", async () => {
    const first = setup(false);
    await first.call("connect");
    expect(first.controls.connect).toHaveBeenCalledOnce();
    const again = setup(false, { pairedTo: () => "owner@example.com" });
    await again.call("connect");
    expect(again.controls.connect).not.toHaveBeenCalled();
    expect(again.asked).toEqual(["Connect this Mac again?"]);
    // Under way: the page only shows it again.
    const half = setup(false, { pairedTo: () => "owner@example.com", connecting: () => true });
    await half.call("connect");
    expect(half.controls.connect).toHaveBeenCalledOnce();
    expect(half.asked).toEqual([]);
  });
});
