import { describe, expect, it } from "vitest";
import { createStepAside, nextAppPid, type StepAsideDeps } from "../src/executors/stepAside";

const SELF = 4242;

function setup(initialFront: number | undefined, next: number | undefined, visible = true) {
  const events: string[] = [];
  const away: boolean[] = [];
  let front = initialFront;
  let shown = visible;
  let pending: (() => void) | null = null;
  const d: StepAsideDeps = {
    selfPid: SELF,
    frontmostPid: async () => front,
    nextApp: async () => next,
    activate: async (pid) => {
      front = pid;
      events.push(`activate ${pid}`);
    },
    mainVisible: () => shown,
    hideMain: () => {
      shown = false;
      events.push("hide");
    },
    showMainInactive: () => {
      shown = true;
      events.push("show");
    },
    steppedAside: (v) => away.push(v),
    restoreAfterMs: 15_000,
    sleep: async () => undefined,
    setTimer: (fn) => {
      pending = fn;
      return 1;
    },
    clearTimer: () => {
      pending = null;
    },
  };
  return { s: createStepAside(d), events, away, fire: () => pending?.(), hasTimer: () => pending !== null, setShown: (v: boolean) => (shown = v) };
}

describe("step aside", () => {
  it("does nothing when another app is in front", async () => {
    const t = setup(657, 900);
    await t.s.before();
    t.s.after();
    expect(t.events).toEqual([]);
    expect(t.hasTimer()).toBe(false);
  });

  it("hides the chat, brings the app behind it forward, and returns after the agent goes quiet", async () => {
    const t = setup(SELF, 657);
    await t.s.before();
    expect(t.events).toEqual(["hide", "activate 657"]);
    t.s.after();
    expect(t.hasTimer()).toBe(true);
    // Another action before the timer: it's pushed back, nothing hides twice.
    await t.s.before();
    expect(t.hasTimer()).toBe(false);
    t.s.after();
    t.fire();
    expect(t.events).toEqual(["hide", "activate 657", "show"]);
  });

  it("restoreNow brings it back at once; a Dock click that already showed it is left alone", async () => {
    const t = setup(SELF, 657);
    await t.s.before();
    t.s.restoreNow();
    expect(t.events.at(-1)).toBe("show");
    const u = setup(SELF, 657);
    await u.s.before();
    u.s.after();
    u.setShown(true);
    u.fire();
    expect(u.events).toEqual(["hide", "activate 657"]);
  });

  it("an Azaris window other than the chat (Settings) still hands the front to the next app", async () => {
    const t = setup(SELF, 657, false);
    expect(await t.s.before()).toBe(false);
    t.s.after();
    expect(t.events).toEqual(["activate 657"]);
    expect(t.hasTimer()).toBe(false);
    expect(t.away).toEqual([]);
  });

  it("says when the chat window goes and when it's back, so the banner can stay up meanwhile", async () => {
    const t = setup(SELF, 657);
    expect(await t.s.before()).toBe(true);
    expect(t.away).toEqual([true]);
    t.s.after();
    // Still away for the next action: nothing new to say.
    expect(await t.s.before()).toBe(false);
    t.s.after();
    t.fire();
    expect(t.away).toEqual([true, false]);
    // Shown again by a Dock click before the timer: still reported back.
    const u = setup(SELF, 657);
    await u.s.before();
    u.s.after();
    u.setShown(true);
    u.fire();
    expect(u.away).toEqual([true, false]);
    // Another app in front: never away.
    const v = setup(657, 900);
    expect(await v.s.before()).toBe(false);
    v.s.restoreNow();
    expect(v.away).toEqual([]);
  });
});

describe("nextAppPid", () => {
  it("skips our windows; falls back to Finder", () => {
    expect(nextAppPid({ windows: [{ pid: SELF }, { pid: 657 }, { pid: 900 }] }, SELF)).toBe(657);
    expect(nextAppPid({ windows: [{ pid: SELF }], apps: [{ pid: 3, bundle: "com.apple.finder" }] }, SELF)).toBe(3);
    expect(nextAppPid({}, SELF)).toBeUndefined();
  });
});
