// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { MacBridge, MacView } from "@/lib/mac-view";

// Settings → Your computer inside the desktop app: this Mac's controls through
// window.azarisDesktop. The app confirms widening changes natively; the panel
// just reflects whatever view the app hands back.

const { ThisMacPanel, MacSections, useMacView } = await import("@/app/app/settings/this-mac-panel");

const VIEW: MacView = {
  paired: true,
  accountEmail: "owner@example.com",
  status: "Connected",
  paused: false,
  roots: [
    { path: "~/Desktop", missing: false },
    { path: "~/Projects", missing: true },
  ],
  readFiles: true,
  changeFiles: false,
  chrome: true,
  agentChrome: true,
  agentChromeStatus: null,
  extensionConnected: false,
  browserService: true,
  chromeAvailable: true,
  rules: [{ id: "r1", agentName: "Scout", label: "in ~/Desktop" }],
  launchAtLogin: false,
  launchAtLoginSupported: true,
};

function fakeBridge(view: MacView = VIEW) {
  let current = view;
  let listener: ((v: MacView) => void) | null = null;
  const calls: string[] = [];
  const answer = (next: Partial<MacView>) => {
    current = { ...current, ...next };
    return Promise.resolve(current);
  };
  const bridge: MacBridge = {
    mac: {
      get: () => Promise.resolve(current),
      onChange: (cb) => {
        listener = cb;
      },
      update: (p) => {
        calls.push(`update:${JSON.stringify(p)}`);
        return answer(p);
      },
      addFolder: () => {
        calls.push("addFolder");
        return answer({ roots: [...current.roots, { path: "~/Work", missing: false }] });
      },
      removeFolder: (p) => {
        calls.push(`remove:${p}`);
        return answer({ roots: current.roots.filter((r) => r.path !== p) });
      },
      revokeRule: (id) => {
        calls.push(`revoke:${id}`);
        return answer({ rules: [] });
      },
      reimportChrome: () => answer({}),
      connect: () => {
        calls.push("connect");
        return Promise.resolve();
      },
      activity: () => Promise.resolve([{ ts: "2026-10-06T00:00:00Z", agent_name: "Scout", tool: "local_files_list", args: "", outcome: "ok", duration_ms: 4 }]),
      openPermission: (kind) => {
        calls.push(`permission:${kind}`);
        return answer({ permissions: { accessibility: current.permissions?.accessibility ?? null, screenRecording: true } });
      },
    },
  };
  return { bridge, calls, push: (v: MacView) => listener?.(v) };
}

let root: Root;
let container: HTMLDivElement;
beforeAll(() => Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }));
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (bridge: MacBridge, agentsOn: number | null = 1) => act(async () => root.render(createElement(ThisMacPanel, { bridge, agentsOn })));
const button = (label: string) => [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const toggle = (label: string) => container.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`);
const radio = (label: string) => [...container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find((b) => b.textContent === label);
const open = (label: string) => [...container.querySelectorAll("button[aria-expanded]")].find((b) => b.textContent?.startsWith(label)) as HTMLButtonElement | undefined;

describe("ThisMacPanel", () => {
  it("shows the Mac's status, what agents can do in plain words, and rules folded away", async () => {
    await render(fakeBridge().bridge);
    const text = container.textContent ?? "";
    expect(text).toContain("Connected. Your agents can use it while it's awake.");
    expect(text).toContain("In Desktop and Projects.");
    expect(toggle("Files")?.getAttribute("aria-checked")).toBe("true");
    expect(radio("Look only")?.getAttribute("aria-checked")).toBe("true");
    expect(text).toContain("What they can do");
    expect(text).toContain("When agents ask you");
    expect(text).toContain("Things you always allow (1)");
    expect(text).not.toContain("Scout in ~/Desktop");
    await act(async () => open("Things you always allow")!.click());
    expect(container.textContent).toContain("Scout in ~/Desktop");
  });

  it("sends each change through the bridge and shows what the app answers", async () => {
    const f = fakeBridge();
    await render(f.bridge);
    await act(async () => radio("Look and change")!.click());
    expect(f.calls).toContain('update:{"readFiles":true,"changeFiles":true}');
    expect(radio("Look and change")?.getAttribute("aria-checked")).toBe("true");
    await act(async () => button("Choose folders")!.click());
    await act(async () => button("Add folder")!.click());
    expect(container.textContent).toContain("~/Work");
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Stop sharing ~/Desktop"]')!.click());
    expect(f.calls).toContain("remove:~/Desktop");
    await act(async () => open("Things you always allow")!.click());
    await act(async () => button("Stop allowing")!.click());
    expect(f.calls).toContain("revoke:r1");
    await act(async () => button("Pause")!.click());
    expect(f.calls).toContain('update:{"paused":true}');
    // Files off turns both off.
    await act(async () => toggle("Files")!.click());
    expect(f.calls).toContain('update:{"readFiles":false,"changeFiles":false}');
  });

  it("offers Connect this Mac when it isn't connected, and follows the app's updates", async () => {
    const f = fakeBridge({ ...VIEW, paired: false, status: "Not connected" });
    await render(f.bridge);
    expect(container.textContent).toContain("Not connected to your account yet.");
    await act(async () => button("Connect this Mac")!.click());
    expect(f.calls).toContain("connect");
    await act(async () => f.push({ ...VIEW, paused: true }));
    expect(container.textContent).toContain("Paused");
  });

  it("offers Resume while paused and not connected: a pause outlasts the connection", async () => {
    const f = fakeBridge({ ...VIEW, paired: false, paused: true, status: "Paused" });
    await render(f.bridge);
    expect(container.textContent).toContain("Paused, and not connected to your account.");
    expect(button("Connect this Mac")).toBeTruthy();
    await act(async () => button("Resume")!.click());
    expect(f.calls).toContain('update:{"paused":false}');
  });

  it("says so when there is no Chrome to use", async () => {
    await render(fakeBridge({ ...VIEW, chrome: false, agentChrome: false, chromeAvailable: false, chromeInstalled: false }).bridge);
    expect(container.textContent).toContain("Needs Google Chrome.");
    expect(container.querySelector<HTMLButtonElement>('[role=switch][aria-label="Websites"]')!.disabled).toBe(true);
  });

  it("says agents that run on this Mac click and type without asking", async () => {
    await render(fakeBridge().bridge);
    expect(container.textContent).toContain("Clicks and typing ask you first.");
    await act(async () => root.render(createElement(ThisMacPanel, { key: "hosting", bridge: fakeBridge({ ...VIEW, hostsAgents: true }).bridge, agentsOn: 1 })));
    const text = container.textContent ?? "";
    expect(text).toContain("Agents that run on this Mac click and type without asking; the rest ask you first.");
    expect(text).toContain("except on websites for agents that run on this Mac");
    expect(text).not.toContain("Clicks and typing ask you first.");
    await act(async () => button("Add to Chrome")?.click() ?? [...container.querySelectorAll("a")].find((x) => x.textContent === "Add to Chrome")!.click());
    expect(container.textContent).not.toContain("they still ask you first");
  });

  it("nudges until this Mac is connected and an agent may use it", async () => {
    await render(fakeBridge({ ...VIEW, paired: false, status: "Not connected" }).bridge, 0);
    expect(container.textContent).toContain("Connect this Mac to your account, then choose which agents can use it.");
    await act(async () => root.render(createElement(ThisMacPanel, { bridge: fakeBridge().bridge, agentsOn: 0 })));
    expect(container.textContent).toContain("Turn on an agent below to let it use this Mac.");
    await act(async () => root.render(createElement(ThisMacPanel, { bridge: fakeBridge().bridge, agentsOn: 2 })));
    expect(container.textContent).not.toContain("Turn on an agent below");
  });

  it("Your screen: a switch, and a Set up line only while macOS still needs an OK", async () => {
    const f = fakeBridge({ ...VIEW, screen: false, permissions: { accessibility: false, screenRecording: false } });
    await render(f.bridge);
    expect(toggle("Your screen")?.getAttribute("aria-checked")).toBe("false");
    expect(button("Set up")).toBeUndefined();
    await act(async () => toggle("Your screen")!.click());
    expect(f.calls).toContain('update:{"screen":true}');
    expect(container.textContent).toContain("Your Mac needs your OK in System Settings.");
    await act(async () => button("Set up")!.click());
    expect(f.calls).toContain("permission:screenRecording");
  });

  it("Ask before agents act: absent when the app doesn't offer it; off, nothing says it asks", async () => {
    await render(fakeBridge().bridge);
    expect(container.textContent).not.toContain("Ask before agents act");
    const { bridge, calls } = fakeBridge({ ...VIEW, screen: true, macApps: true, messages: true, terminal: true, remoteApprovals: true, askFirst: true });
    await act(async () => root.render(createElement(ThisMacPanel, { key: "asks", bridge, agentsOn: 1 })));
    expect(container.textContent).toMatch(/asks you first/);
    await act(async () => toggle("Ask before agents act on this Mac")!.click());
    expect(calls).toContain('update:{"askFirst":false}');
    expect(container.textContent).not.toMatch(/asks? you first|asking you first/);
    expect(container.textContent).not.toContain("Answer from your phone too");
  });

  it("hides Your screen and Mail and Calendar on app versions without them", async () => {
    await render(fakeBridge().bridge);
    expect(toggle("Your screen")).toBeNull();
    expect(toggle("Mail and Calendar")).toBeNull();
  });

  it("Text messages: the switch, and Full Disk Access explained when it's missing", async () => {
    const f = fakeBridge({ ...VIEW, messages: true, permissions: { accessibility: null, screenRecording: null, apps: { fullDiskAccess: "denied", messages: "granted" } } });
    const opened: string[] = [];
    f.bridge.mac.openPermission = (kind) => {
      opened.push(kind);
      return Promise.resolve(null);
    };
    await render(f.bridge);
    expect(toggle("Text messages")?.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("Full Disk Access, then quit and reopen it.");
    await act(async () => button("Set up")!.click());
    expect(opened).toEqual(["fullDiskAccess"]);
  });

  it("Text messages: per-agent Send without asking, through the app (which confirms turning it on)", async () => {
    const f = fakeBridge({ ...VIEW, messages: true, autoSend: ["a2"] });
    const sets: string[] = [];
    f.bridge.mac.setAutoSend = (id, name, on) => {
      sets.push(`${id}:${name}:${on}`);
      return Promise.resolve({ ...VIEW, messages: true, autoSend: on ? ["a1", "a2"] : [] });
    };
    const agents = [
      { id: "a1", name: "Zaro" },
      { id: "a2", name: "Track" },
    ];
    function Sections() {
      return createElement(MacSections, { bridge: f.bridge, mac: useMacView(f.bridge), agents });
    }
    await act(async () => root.render(createElement(Sections)));
    expect(container.textContent).toContain("Send without asking");
    expect(container.textContent).toContain("Agents you allow below send without asking");
    expect(toggle("Zaro sends texts without asking")?.getAttribute("aria-checked")).toBe("false");
    expect(toggle("Track sends texts without asking")?.getAttribute("aria-checked")).toBe("true");
    await act(async () => toggle("Zaro sends texts without asking")!.click());
    expect(sets).toEqual(["a1:Zaro:true"]);
    expect(toggle("Zaro sends texts without asking")?.getAttribute("aria-checked")).toBe("true");
  });

  it("Text messages: no Send without asking on app versions without it, or with Text messages off", async () => {
    const agents = [{ id: "a1", name: "Zaro" }];
    const old = fakeBridge({ ...VIEW, messages: true });
    function Old() {
      return createElement(MacSections, { bridge: old.bridge, mac: useMacView(old.bridge), agents });
    }
    await act(async () => root.render(createElement(Old)));
    expect(container.textContent).not.toContain("Send without asking");
    const off = fakeBridge({ ...VIEW, messages: false, autoSend: [] });
    off.bridge.mac.setAutoSend = () => Promise.resolve(null);
    function Off() {
      return createElement(MacSections, { bridge: off.bridge, mac: useMacView(off.bridge), agents });
    }
    await act(async () => root.render(createElement(Off)));
    expect(container.textContent).not.toContain("Send without asking");
  });

  it("Mail and Calendar: names the apps that still need an OK", async () => {
    const apps = { mail: "not_running", calendar: "granted", contacts: "denied", notes: "not_determined", reminders: "granted" };
    const f = fakeBridge({ ...VIEW, macApps: true, permissions: { accessibility: null, screenRecording: null, apps } });
    f.bridge.mac.openPermission = (kind) => {
      f.calls.push(`permission:${kind}`);
      return Promise.resolve({ ...VIEW, macApps: true, permissions: { accessibility: null, screenRecording: null, apps: { ...apps, [kind]: "granted" } } });
    };
    await render(f.bridge);
    expect(toggle("Mail and Calendar")?.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("Mail, Contacts and Notes need your OK.");
    await act(async () => button("Set up")!.click());
    expect(f.calls).toContain("permission:mail");
    expect(container.textContent).toContain("Contacts and Notes need your OK.");
  });

  it("Websites: Add to Chrome opens the store through the app, a link on older apps, says what's next, and turns to connected", async () => {
    const f = fakeBridge();
    const opened = vi.fn().mockResolvedValue(true);
    f.bridge.mac.addChromeExtension = opened;
    await render(f.bridge);
    expect(container.textContent).toContain("Use your own Chrome");
    expect(container.textContent).not.toContain("Add extension");
    await act(async () => button("Add to Chrome")!.click());
    expect(opened).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("then Add extension");

    await act(async () => root.render(createElement(ThisMacPanel, { bridge: fakeBridge().bridge, agentsOn: 1 })));
    const link = [...container.querySelectorAll("a")].find((a) => a.textContent === "Add to Chrome");
    expect(link?.getAttribute("href")).toBe("https://chromewebstore.google.com/detail/ipcfglfcahonhhlpimbaegjncjgiieag");

    await act(async () => root.render(createElement(ThisMacPanel, { bridge: fakeBridge({ ...VIEW, extensionConnected: true }).bridge, agentsOn: 1 })));
    expect(container.textContent).toContain("Your own Chrome is connected.");
    expect(container.textContent).not.toContain("Add to Chrome");
    expect(container.textContent).not.toContain("More options");
  });

  it("shows what agents did on demand", async () => {
    await render(fakeBridge().bridge);
    expect(container.textContent).not.toContain("local_files_list");
    await act(async () => open("What agents did on this Mac")!.click());
    expect(container.textContent).toContain("local_files_list");
  });
});
