import { describe, expect, it } from "vitest";
import { handOffToKeepOpen, keepingOpen, keepOpen, stopKeepingOpen, type KeepOpenItems } from "../../src/hosting/keepOpen";

/** Electron's login items: the plain one and the agent service. */
function fakeItems(openAtLogin = true) {
  const state = { openAtLogin, agent: "not-registered" as "not-registered" | "enabled" };
  const items: KeepOpenItems = {
    getLoginItemSettings: (o) => (o?.type === "agentService" ? { status: state.agent, openAtLogin: state.agent === "enabled" } : { openAtLogin: state.openAtLogin }),
    setLoginItemSettings: (s) => {
      if (s.type === "agentService") state.agent = s.openAtLogin ? "enabled" : "not-registered";
      else state.openAtLogin = s.openAtLogin;
    },
  };
  return { items, state };
}

describe("keeping the app open on a hosting Mac", () => {
  it("registers the agent once and drops the plain login item", () => {
    const { items, state } = fakeItems(true);
    const logs: string[] = [];
    keepOpen(items, (m) => logs.push(m));
    expect(keepingOpen(items)).toBe(true);
    expect(state.openAtLogin).toBe(false);
    keepOpen(items, (m) => logs.push(m));
    expect(logs).toEqual(["keep-open agent: enabled"]);
  });

  it("puts the login item back as asked when hosting goes", () => {
    const { items, state } = fakeItems(true);
    keepOpen(items, () => {});
    stopKeepingOpen(items, true);
    expect(keepingOpen(items)).toBe(false);
    expect(state.openAtLogin).toBe(true);
  });

  it("never throws out of a refused registration", () => {
    const items: KeepOpenItems = {
      getLoginItemSettings: () => ({ status: "not-found", openAtLogin: false }),
      setLoginItemSettings: () => {
        throw new Error("Operation not permitted");
      },
    };
    const logs: string[] = [];
    expect(() => keepOpen(items, (m) => logs.push(m))).not.toThrow();
    expect(logs[0]).toMatch(/not permitted/);
  });
});

describe("handing a stray copy over to the keep-open agent", () => {
  const base = (over: Partial<Parameters<typeof handOffToKeepOpen>[1]> = {}) => {
    const spawned: string[] = [];
    return {
      spawned,
      deps: { uid: 501, argv: ["Azaris"], env: { XPC_SERVICE_NAME: "application.ai.azaris.desktop.123" }, runSync: () => true, spawnDetached: (s: string) => spawned.push(s), ...over },
    };
  };

  it("hands over when the agent keeps the app open but didn't start this copy", () => {
    const { items } = fakeItems();
    keepOpen(items, () => {});
    const { deps, spawned } = base();
    expect(handOffToKeepOpen(items, deps)).toBe(true);
    expect(spawned[0]).toBe("sleep 2; /bin/launchctl kickstart gui/501/ai.azaris.desktop.agent || /usr/bin/open -b ai.azaris.desktop --args --azaris-no-handoff");
  });

  it("stays when the agent started it, when told not to, when there's no agent, or launchd doesn't know it", () => {
    const { items } = fakeItems();
    expect(handOffToKeepOpen(items, base().deps)).toBe(false); // no agent yet
    keepOpen(items, () => {});
    expect(handOffToKeepOpen(items, base({ env: { XPC_SERVICE_NAME: "ai.azaris.desktop.agent" } }).deps)).toBe(false);
    expect(handOffToKeepOpen(items, base({ argv: ["Azaris", "--azaris-no-handoff"] }).deps)).toBe(false);
    expect(handOffToKeepOpen(items, base({ runSync: () => false }).deps)).toBe(false);
  });
});
