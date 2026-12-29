// A small in-memory `chrome` for tests: tabs, tab groups, debugger, runtime
// native ports, storage.session. Only what the extension uses.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { HOST_NAME } from "../src/connection";

type Fn = (...a: any[]) => any;

class Evt<T extends Fn> {
  listeners: T[] = [];
  addListener(cb: T) {
    this.listeners.push(cb);
  }
  removeListener(cb: T) {
    this.listeners = this.listeners.filter((l) => l !== cb);
  }
  fire(...a: Parameters<T>) {
    for (const l of [...this.listeners]) l(...a);
  }
}

export interface FakeTab {
  id: number;
  windowId: number;
  groupId: number;
  url: string;
  title: string;
  active: boolean;
}

export class FakePort {
  onMessage = new Evt<(m: unknown) => void>();
  onDisconnect = new Evt<() => void>();
  sent: any[] = [];
  postMessage(m: unknown) {
    this.sent.push(m);
  }
  disconnect() {}
}

export function fakeChrome() {
  let nextTab = 100;
  let nextGroup = 1;
  let nextWindow = 2; // window 1 is the owner's
  const windowsMade: { id: number; focused?: boolean }[] = [];
  const tabs = new Map<number, FakeTab>();
  const groups = new Map<number, { id: number; windowId: number; title?: string; color?: string }>();
  const attached = new Set<number>();
  const cdpHandlers: Record<string, (tabId: number, params: any) => any> = {};
  const cdpCalls: { tabId: number; method: string; params: any }[] = [];
  const ports: FakePort[] = [];
  const session: Record<string, unknown> = {};
  let lastError: { message: string } | undefined;
  /** Chrome running with no window it calls current (all closed or minimised on macOS). */
  const state = { noCurrentWindow: false };

  const c = {
    tabs: {
      onRemoved: new Evt<(id: number) => void>(),
      onUpdated: new Evt<() => void>(),
      onCreated: new Evt<() => void>(),
      async remove(ids: number | number[]) {
        for (const id of Array.isArray(ids) ? ids : [ids]) {
          tabs.delete(id);
          c.tabs.onRemoved.fire(id);
        }
      },
      reloaded: [] as number[],
      async reload(id: number) {
        if (!tabs.has(id)) throw new Error(`No tab with id: ${id}.`);
        c.tabs.reloaded.push(id);
      },
      async update(id: number, o: { active?: boolean }) {
        Object.assign(tabs.get(id)!, o);
        return { ...tabs.get(id)! };
      },
      async query(q: { windowId?: number }) {
        // As Chrome answers an extension without the "tabs" permission: no url or title.
        return [...tabs.values()].filter((t) => q.windowId === undefined || t.windowId === q.windowId).map(({ url: _u, title: _t, ...t }) => ({ ...t }));
      },
      async get(id: number) {
        const t = tabs.get(id);
        if (!t) throw new Error(`No tab with id: ${id}.`);
        return { ...t };
      },
      async create(o: { windowId?: number; url?: string; active?: boolean }) {
        if (o.windowId === undefined && state.noCurrentWindow) throw new Error("No current window");
        const t: FakeTab = { id: nextTab++, windowId: o.windowId ?? 1, groupId: -1, url: o.url ?? "about:blank", title: "", active: !!o.active };
        tabs.set(t.id, t);
        return { ...t };
      },
      async group(o: { groupId?: number; tabIds: number[]; createProperties?: { windowId?: number } }) {
        const gid = o.groupId ?? nextGroup++;
        if (!groups.has(gid)) groups.set(gid, { id: gid, windowId: o.createProperties?.windowId ?? tabs.get(o.tabIds[0]!)!.windowId });
        for (const id of o.tabIds) tabs.get(id)!.groupId = gid;
        return gid;
      },
    },
    windows: {
      async getLastFocused() {
        if (state.noCurrentWindow) throw new Error("No last-focused window");
        return { id: 1, type: "normal" };
      },
      async create(o: { url?: string; focused?: boolean }) {
        const id = nextWindow++;
        windowsMade.push({ id, focused: o.focused });
        const t = await c.tabs.create({ windowId: id, url: o.url ?? "chrome://newtab/", active: true });
        return { id, tabs: [t] };
      },
    },
    tabGroups: {
      async get(id: number) {
        const g = groups.get(id);
        if (!g) throw new Error(`No group with id: ${id}.`);
        return { ...g };
      },
      async query(q: { title?: string }) {
        return [...groups.values()].filter((g) => q.title === undefined || g.title === q.title);
      },
      async update(id: number, o: { title?: string; color?: string }) {
        Object.assign(groups.get(id)!, o);
        return groups.get(id);
      },
      async move(id: number, o: { windowId?: number; index: number }) {
        const g = groups.get(id)!;
        if (o.windowId !== undefined) {
          g.windowId = o.windowId;
          for (const t of tabs.values()) if (t.groupId === id) t.windowId = o.windowId;
        }
        return { ...g };
      },
    },
    debugger: {
      onEvent: new Evt<(s: { tabId?: number }, method: string, params?: object) => void>(),
      onDetach: new Evt<(s: { tabId?: number }, reason: string) => void>(),
      async attach(t: { tabId: number }, version: string) {
        if (version !== "1.3") throw new Error("bad version");
        if (attached.has(t.tabId)) throw new Error("Another debugger is already attached to the tab with id: " + t.tabId);
        attached.add(t.tabId);
      },
      async detach(t: { tabId: number }) {
        attached.delete(t.tabId);
      },
      async getTargets() {
        return [...tabs.values()].map((t) => ({ id: `T${t.id}`, tabId: t.id, type: "page", url: t.url, title: t.title, attached: attached.has(t.id) }));
      },
      async sendCommand(t: { tabId: number }, method: string, params?: object) {
        if (!attached.has(t.tabId)) throw new Error("Debugger is not attached to the tab with id: " + t.tabId);
        cdpCalls.push({ tabId: t.tabId, method, params });
        const h = cdpHandlers[method];
        return h ? h(t.tabId, params ?? {}) : {};
      },
    },
    storage: {
      session: {
        async get(k: string) {
          return { [k]: session[k] };
        },
        async set(o: Record<string, unknown>) {
          Object.assign(session, o);
        },
      },
    },
    runtime: {
      get lastError() {
        return lastError;
      },
      getManifest: () => ({ version: "0.1.0" }),
      connectNative(name: string) {
        if (name !== HOST_NAME) throw new Error("bad host");
        const p = new FakePort();
        ports.push(p);
        return p;
      },
    },
  };

  return {
    chrome: c as unknown as typeof chrome,
    tabs,
    groups,
    windowsMade,
    state,
    attached,
    cdpHandlers,
    cdpCalls,
    ports,
    /** Simulates Chrome detaching the debugger (user cancelled the bar, tab closed, …). */
    detach(tabId: number, reason: string) {
      attached.delete(tabId);
      c.debugger.onDetach.fire({ tabId }, reason);
    },
    event(tabId: number, method: string, params: object = {}) {
      c.debugger.onEvent.fire({ tabId }, method, params);
    },
    disconnectPort(p: FakePort, message?: string) {
      lastError = message ? { message } : undefined;
      p.onDisconnect.fire();
      lastError = undefined;
    },
  };
}
