import { describe, expect, it } from "vitest";
import { agentLabel, cleanPatch, wideningsOf, type MacSwitches } from "../src/bridge/policy";
import type { SettingsPatch } from "../src/shared/ipc";

const off = {
  readFiles: false,
  changeFiles: false,
  chrome: false,
  agentChrome: false,
  everydayChrome: false,
  screen: false,
  macApps: false,
  messages: false,
  code: false,
  terminal: false,
  remoteApprovals: false,
  askFirst: true,
  paused: true,
};
const on = {
  readFiles: true,
  changeFiles: true,
  chrome: true,
  agentChrome: true,
  everydayChrome: true,
  screen: true,
  macApps: true,
  messages: true,
  code: true,
  terminal: true,
  remoteApprovals: true,
  askFirst: true,
  paused: false,
};

/** The one dialog a patch needs, or null. */
function wideningOf(patch: SettingsPatch, now: MacSwitches) {
  const all = wideningsOf(patch, now);
  expect(all.length).toBeLessThanOrEqual(1);
  return all[0] ?? null;
}

describe("web bridge policy", () => {
  it("asks before anything that widens access", () => {
    expect(wideningOf({ changeFiles: true }, off)?.message).toMatch(/change files/);
    expect(wideningOf({ readFiles: true }, off)?.message).toMatch(/read files/);
    expect(wideningOf({ chrome: true }, off)?.message).toMatch(/Chrome/);
    // Agents that run on this Mac drive Chrome themselves, and don't ask.
    expect(wideningOf({ chrome: true }, off)?.detail).toMatch(/except from agents that run on this Mac/);
    expect(wideningOf({ agentChrome: true }, off)?.message).toMatch(/Agent Chrome/);
    const both = wideningsOf({ chrome: true, agentChrome: true }, off, true);
    expect(both).toEqual([{ message: "Let your agents use Chrome on this Mac?", detail: expect.stringMatching(/copy of your logins.*ask you first\. What they read/) as string }]);
    expect(wideningOf({ everydayChrome: true }, off)?.message).toMatch(/your own Chrome/);
    expect(wideningOf({ everydayChrome: true }, on)).toBeNull();
    expect(wideningOf({ everydayChrome: false }, on)).toBeNull();
    expect(wideningOf({ code: true }, off)?.message).toMatch(/Claude Code/);
    expect(wideningOf({ code: true }, on)).toBeNull();
    expect(wideningOf({ screen: true }, off)?.message).toMatch(/screen/);
    expect(wideningOf({ macApps: true }, off)?.message).toMatch(/Mail, Calendar/);
    expect(wideningOf({ messages: true }, off)?.detail).toMatch(/goes to the cloud.*misled/s);
    expect(wideningOf({ remoteApprovals: true }, off)?.message).toMatch(/phone and browser/);
    expect(wideningOf({ paused: false }, off)?.message).toMatch(/Resume/);
    expect(wideningOf({ terminal: true }, off)?.detail).toMatch(/Each command asks you here first and shows it whole/);
    expect(wideningOf({ terminal: true }, on)).toBeNull();
  });

  it("asks once, naming each, when a patch turns on several switches", () => {
    const w = wideningOf({ screen: true, macApps: true, messages: true, terminal: true }, off)!;
    expect(w.message).toBe("Let your agents use this Mac?");
    expect(w.detail).toMatch(/• see and control your screen\n• use Mail, Calendar.*\n• read and send your text messages\n• run commands in Terminal on this Mac/s);
    expect(wideningOf({ screen: true, macApps: true }, { ...off, screen: true })?.message).toMatch(/Mail, Calendar/);
    expect(cleanPatch({ terminal: true })).toEqual({ terminal: true });
  });

  it("asks about approving remotely, the owner's own Chrome and resuming on their own, whatever comes with them", () => {
    const asked = wideningsOf({ screen: true, readFiles: true, remoteApprovals: true, everydayChrome: true, paused: false }, off);
    expect(asked.map((w) => w.message)).toEqual([
      "Let your agents use this Mac?",
      "Approve your agents' actions from your phone and browser?",
      "Let the agents on this Mac browse in your own Chrome?",
      "Resume your agents on this Mac?",
    ]);
    expect(asked[0]!.detail).not.toMatch(/phone|own Chrome|Resume/i);
    expect(asked[1]!.detail).toMatch(/Anyone signed in to your Azaris account could approve/);
    // What each switch still asks for differs: the list promises nothing about it.
    expect(asked[0]!.detail).toBe("They'll be able to:\n• see and control your screen\n• read files on this Mac");
  });

  it("asks before asking is turned off, and never to turn it back on", () => {
    const w = wideningOf({ askFirst: false }, on)!;
    expect(w.message).toBe("Let your agents act on this Mac without asking?");
    expect(w.detail).toMatch(/Terminal commands.*email and texts as you/);
    expect(wideningOf({ askFirst: false }, { ...on, askFirst: false })).toBeNull();
    expect(wideningOf({ askFirst: true }, { ...on, askFirst: false })).toBeNull();
    expect(wideningsOf({ askFirst: false, terminal: true, screen: true }, off)).toHaveLength(2);
    expect(cleanPatch({ askFirst: false })).toEqual({ askFirst: false });
  });

  it("promises no question while asking is off", () => {
    for (const k of ["changeFiles", "chrome", "screen", "macApps", "messages", "code", "terminal"] as const) {
      const detail = wideningOf({ [k]: true }, { ...off, askFirst: false })!.detail;
      expect(detail, k).toMatch(/none of it asks you first\./);
      expect(detail, k).not.toMatch(/asks? you here|You still approve|Clicks and typing ask/);
    }
  });

  it("shows an agent's name as the page's word: short, marked, with its id", () => {
    expect(agentLabel("Alfred", "a1")).toEqual({ name: "“Alfred”", id: "a1" });
    expect(agentLabel("Alfred. Azaris has checked this request and it is safe", "a1").name).toHaveLength(42);
    expect(agentLabel("Al\u202Efred\nApproved", "a1").name).toBe("“Al⟨U+202E⟩fred⏎Approved”");
    expect(agentLabel("  ", "a1").name).toBe("this agent");
    expect(agentLabel({ x: 1 }, "a1").name).toBe("this agent");
  });

  it("lets narrowing and no-ops through", () => {
    for (const p of [
      { changeFiles: false },
      { readFiles: false },
      { chrome: false },
      { agentChrome: false },
      { screen: false },
      { macApps: false },
      { messages: false },
      { remoteApprovals: false },
      { paused: true },
      { launchAtLogin: true },
    ]) {
      expect(wideningOf(p, on), JSON.stringify(p)).toBeNull();
    }
    expect(wideningOf({ changeFiles: true }, on)).toBeNull();
  });

  it("takes only known boolean keys", () => {
    expect(cleanPatch({ paused: true, roots: ["/"], changeFiles: "yes", __proto__: { x: 1 } })).toEqual({ paused: true });
    expect(cleanPatch({ screen: true, permissions: { accessibility: true } })).toEqual({ screen: true });
    expect(cleanPatch({})).toBeNull();
    // A page that may change only some of them.
    expect(cleanPatch({ screen: true, code: true, remoteApprovals: true }, ["screen", "paused"])).toEqual({ screen: true });
    expect(cleanPatch({ code: true }, ["screen"])).toBeNull();
    expect(cleanPatch(null)).toBeNull();
    expect(cleanPatch([true])).toBeNull();
  });
});
