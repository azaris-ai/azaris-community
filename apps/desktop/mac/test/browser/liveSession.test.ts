import { expect, it } from "vitest";
import { LiveSession, viewMemory, type ShownChrome, type ViewSocket } from "../../src/browser/liveSession";

/** A Chrome with these tabs open, which reports them the way Chrome does: each as created, before it answers setDiscoverTargets. */
function chromeWith(ids: string[]) {
  const infos = ids.map((id) => ({ targetId: id, type: "page", url: `https://example.com/${id}`, title: id }));
  const handlers = new Map<string, (p: unknown) => void>();
  const activated: string[] = [];
  const created = (targetInfo: unknown) => handlers.get("Target.targetCreated")?.({ targetInfo });
  const conn = {
    on: (method: string, fn: (p: unknown) => void) => (handlers.set(method, fn), () => {}),
    onClosed: () => {},
    close: () => {},
    send: async (method: string, params: { targetId?: string } = {}) => {
      if (method === "Target.setDiscoverTargets") {
        for (const t of infos) created(t);
        // The view's own work runs between the reports and the answer.
        await new Promise((r) => setTimeout(r, 50));
      }
      if (method === "Target.getTargets") return { targetInfos: infos };
      if (method === "Target.attachToTarget") return { sessionId: `session-${params.targetId}` };
      if (method === "Target.activateTarget") activated.push(params.targetId!);
      return {};
    },
  };
  const shown = { conn, yours: false, recent: async () => ids } as unknown as ShownChrome;
  const opens = (id: string) => {
    const t = { targetId: id, type: "page", url: `https://example.com/${id}`, title: id };
    infos.push(t);
    created(t);
  };
  return { shown, activated, opens };
}

async function view(shown: ShownChrome, owners: string | null) {
  const sent: { type: string; tabs?: { id: string; active: boolean }[] }[] = [];
  const ws = { readyState: 1, bufferedAmount: 0, send: (m: string) => void sent.push(JSON.parse(m)), on: () => {}, close: () => {} } as unknown as ViewSocket;
  const memory = viewMemory();
  memory.set(owners);
  const s = new LiveSession(ws, { open: async () => shown }, () => {}, memory);
  await s.start();
  const settle = () => new Promise((r) => setTimeout(r, 250));
  await settle();
  const active = () => [...new Set(sent.flatMap((m) => m.tabs?.filter((t) => t.active).map((t) => t.id) ?? []))];
  return { s, settle, active };
}

it("reopens straight on the owner's tab, without bringing the others forward", async () => {
  const { shown, activated } = chromeWith(["agent", "owners", "other"]);
  const v = await view(shown, "owners");
  v.s.close();
  expect(activated).toEqual(["owners"]);
  expect(v.active()).toEqual(["owners"]);
});

it("opens straight on the tab used last, then follows a tab the agent opens", async () => {
  const { shown, activated, opens } = chromeWith(["agent", "other"]);
  const v = await view(shown, null);
  expect(activated).toEqual(["agent"]);
  opens("newer");
  await v.settle();
  v.s.close();
  expect(activated).toEqual(["agent", "newer"]);
});
