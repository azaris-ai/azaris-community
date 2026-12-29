import type { AXNode, CdpSession } from "../../src/shared/browser";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Handler = (params: any) => any;

export class FakeCdp implements CdpSession {
  calls: { method: string; params: any }[] = [];
  handlers: Record<string, Handler> = {};
  listeners = new Map<string, Set<(p: any) => void>>();
  url = "https://shop.example.com/admin";
  title = "Admin";

  constructor(handlers: Record<string, Handler> = {}) {
    this.handlers = {
      "Page.enable": () => ({}),
      "Page.getFrameTree": () => ({ frameTree: { frame: { id: "main", loaderId: "L0" } } }),
      "Page.getNavigationHistory": () => ({ currentIndex: 0, entries: [{ id: 1, url: this.url, title: this.title }] }),
      "DOMSnapshot.captureSnapshot": () => {
        throw new Error("not supported");
      },
      // As Chrome answers it: the one node, out of the whole tree.
      "Accessibility.getPartialAXTree": (p) => ({
        nodes: (this.handlers["Accessibility.getFullAXTree"]?.({})?.nodes ?? []).filter((n: AXNode) => n.backendDOMNodeId === p.backendNodeId),
      }),
      ...handlers,
    };
  }

  async send(method: string, params?: Record<string, unknown>): Promise<any> {
    this.calls.push({ method, params });
    const h = this.handlers[method];
    if (!h) return {};
    return h(params ?? {});
  }

  on(event: string, cb: (p: any) => void): () => void {
    let s = this.listeners.get(event);
    if (!s) this.listeners.set(event, (s = new Set()));
    s.add(cb);
    return () => s!.delete(cb);
  }

  emit(event: string, params: any = {}): void {
    for (const cb of [...(this.listeners.get(event) ?? [])]) cb(params);
  }

  methods(): string[] {
    return this.calls.map((c) => c.method);
  }

  callsOf(method: string): any[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.params);
  }
}

let nid = 0;
/** Tiny AX tree builder: ax("button", "Save", {backend: 5}, [...children]). */
export function ax(role: string, name: string, extra: Partial<AXNode> & { backend?: number; props?: Record<string, unknown> } = {}, children: AXNode[][] = []): AXNode[] {
  const id = String(++nid);
  const { backend, props, ...rest } = extra;
  const kids = children.map((c) => c[0]!);
  for (const k of kids) k.parentId = id;
  const node: AXNode = {
    nodeId: id,
    role: { type: "role", value: role },
    name: { type: "computedString", value: name },
    childIds: kids.map((k) => k.nodeId),
    ...(backend !== undefined ? { backendDOMNodeId: backend } : {}),
    ...(props ? { properties: Object.entries(props).map(([n, v]) => ({ name: n, value: { value: v } })) } : {}),
    ...rest,
  };
  return [node, ...children.flat()];
}

/** A DOMSnapshot result where every listed backend id is laid out with the given size. */
export function domSnapshot(nodes: { id: number; w?: number; h?: number; attrs?: [string, string][] }[]): any {
  const strings: string[] = [];
  const s = (x: string) => {
    let i = strings.indexOf(x);
    if (i < 0) i = strings.push(x) - 1;
    return i;
  };
  const backendNodeId: number[] = [];
  const attributes: number[][] = [];
  const nodeIndex: number[] = [];
  const bounds: number[][] = [];
  nodes.forEach((n, i) => {
    backendNodeId.push(n.id);
    attributes.push((n.attrs ?? []).flatMap(([k, v]) => [s(k), s(v)]));
    if (n.w !== undefined) {
      nodeIndex.push(i);
      bounds.push([0, 0, n.w, n.h ?? 10]);
    }
  });
  return { documents: [{ nodes: { backendNodeId, attributes }, layout: { nodeIndex, bounds } }], strings };
}
