// Remote approvals: a prompt is also offered up
// the tunnel, so the owner can answer from the chat on the web or a phone.
// Whichever answer comes first wins — the local one (notification or
// window) or a remote one — and the Mac tells the gateway it's settled either way.
// The Mac stays the judge: it only takes an answer for a prompt it is still
// waiting on, and only while the owner allows remote approvals.
import type { ApprovalDecision, ApprovalView, PresentedApproval, Presenter } from "./approvals";

/** An approval as it travels up the tunnel. */
export interface ApprovalWire {
  id: string;
  agent_id: string;
  agent_name: string;
  tool: string;
  action: string;
  summary: string;
  detail?: string;
  allow_always: boolean;
  always_label?: string;
  expires_at: number;
}

/**
 * What the servers keep of each field, in bytes;
 * it cuts the rest without a mark.
 */
const CARD_MAX = { agentName: 300, action: 300, alwaysLabel: 300, summary: 1_200, detail: 20_000 } as const;

/**
 * True when the card can show the whole request. One that can't is answered
 * on the Mac only, in a window that shows all of it.
 */
export function fitsCard(v: ApprovalView): boolean {
  return (Object.keys(CARD_MAX) as (keyof typeof CARD_MAX)[]).every((k) => Buffer.byteLength(v[k] ?? "") <= CARD_MAX[k]);
}

export function toWire(v: ApprovalView): ApprovalWire {
  return {
    id: v.id,
    agent_id: v.agentId ?? "",
    agent_name: v.agentName,
    tool: v.tool,
    action: v.action ?? v.summary,
    summary: v.summary,
    ...(v.detail !== undefined ? { detail: v.detail } : {}),
    allow_always: v.allowAlways,
    ...(v.alwaysLabel !== undefined ? { always_label: v.alwaysLabel } : {}),
    expires_at: v.expiresAt,
  };
}

export interface RemoteAnswer {
  id: string;
  decision: ApprovalDecision;
  via: string;
}

export interface RemoteApprovalsDeps {
  /** The owner's "Allow approvals from your phone and browser". */
  enabled(): boolean;
  /** Sends one frame up the tunnel; false when it isn't open. */
  send(frame: object): boolean;
}

export interface RemoteApprovals {
  /** A presenter that also offers each prompt up the tunnel. */
  wrap(local: Presenter): Presenter;
  /** An approval_answer frame from the gateway. */
  answer(a: RemoteAnswer): void;
  /** After a reconnect: offer what's still waiting again (the gateway forgot it). */
  reoffer(): void;
}

export function createRemoteApprovals(deps: RemoteApprovalsDeps): RemoteApprovals {
  const open = new Map<string, { view: ApprovalView; resolve(a: RemoteAnswer): void }>();

  const offer = (view: ApprovalView) => {
    if (deps.enabled() && fitsCard(view)) deps.send({ type: "approval_request", approval: toWire(view) });
  };

  return {
    wrap(local) {
      return (view): PresentedApproval => {
        let remote!: (a: RemoteAnswer) => void;
        const remoteAnswer = new Promise<RemoteAnswer>((r) => (remote = r));
        const shown = local(view);
        open.set(view.id, { view, resolve: remote });
        offer(view);
        let via: string | undefined;
        const answer = Promise.race([
          shown.answer.then((d) => {
            via = "mac";
            return d;
          }),
          remoteAnswer.then((a) => {
            via = a.via || "web";
            return a.decision;
          }),
        ]);
        return {
          answer,
          via: () => via,
          close() {
            shown.close();
            if (open.delete(view.id) && fitsCard(view)) deps.send({ type: "approval_settled", id: view.id });
          },
        };
      };
    },
    answer(a) {
      const entry = open.get(a.id);
      // Only for a prompt still waiting, and only while the owner allows it.
      if (!entry || !deps.enabled() || !fitsCard(entry.view)) return;
      entry.resolve(a);
    },
    reoffer() {
      for (const { view } of open.values()) {
        if (view.expiresAt > Date.now()) offer(view);
      }
    },
  };
}

/** Parses the gateway's approval_answer frame; null for anything else. */
export function parseApprovalAnswer(raw: string): RemoteAnswer | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (o.type !== "approval_answer" || typeof o.id !== "string" || o.id === "") return null;
  if (o.decision !== "allow" && o.decision !== "allow_always" && o.decision !== "deny") return null;
  return { id: o.id, decision: o.decision, via: typeof o.via === "string" ? o.via.slice(0, 32) : "web" };
}
