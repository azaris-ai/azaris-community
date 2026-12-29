// Approval requests: reads are free, writes ask, no answer in 120 s is a no,
// and "always" rules answer for the owner.
//
// Two layers:
//   createApprovals()     — shows one request through a Presenter (the Electron
//                           window in approvalWindow.ts, or a fake in tests).
//                           Whatever happens first wins: answer, timeout,
//                           window closed, or the call's deadline.
//   createToolApprover()  — what ToolContext.approve() runs on: a stored
//                           "always" rule (agent_id, class, scope) answers
//                           without UI; otherwise it asks, and "Always allow"
//                           stores the rule(s).

import { isInside } from "./paths";
import type { AlwaysClass, ToolApprovalOutcome, ToolApprovalRequest } from "./toolContext";
import { visibleLine, visibleText } from "./visibleText";

export type ApprovalDecision = "allow" | "allow_always" | "deny";
/** What one prompt ended with. "timeout" = nobody answered in time (or the call's deadline passed). */
export type ApprovalResult = ApprovalDecision | "timeout";

export interface ApprovalRequest {
  agentName: string;
  /** The asking agent (remote approvals show the card in its chat). */
  agentId?: string;
  tool: string;
  /** Verb phrase for the title ("Save a file"); the window falls back to `summary`. */
  action?: string;
  summary: string;
  detail?: string;
  /** False for sends and trash: those ask every time. */
  allowAlways: boolean;
  /** Button text after "Always allow <agent> ", e.g. "in ~/Documents". */
  alwaysLabel?: string;
  /** Aborted when the call's deadline passes: the window closes. */
  signal?: AbortSignal;
  /** Told where the answer came from: "mac", or a remote session ("web"). */
  onAnswered?(via: string): void;
}

export interface ApprovalView extends Omit<ApprovalRequest, "signal" | "onAnswered"> {
  id: string;
  expiresAt: number;
}

export interface PresentedApproval {
  /** Resolves when the owner answers; resolving with null = window closed. */
  answer: Promise<ApprovalDecision | null>;
  close(): void;
  /** Where the answer came from, once there is one ("mac" when unset). */
  via?(): string | undefined;
}

export type Presenter = (view: ApprovalView) => PresentedApproval;

export const APPROVAL_TIMEOUT_MS = 120_000;

export interface ApprovalDeps {
  present: Presenter;
  /** How long a prompt waits (read per prompt: remote approvals wait longer). */
  timeoutMs?: number | (() => number);
  now?: () => number;
  newId?: () => string;
}

let seq = 0;

export type RequestApproval = (req: ApprovalRequest) => Promise<ApprovalResult>;

export function createApprovals(deps: ApprovalDeps): RequestApproval {
  const timeoutOf = () => (typeof deps.timeoutMs === "function" ? deps.timeoutMs() : (deps.timeoutMs ?? APPROVAL_TIMEOUT_MS));
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? (() => `appr-${++seq}-${now()}`);

  return function requestApproval(req: ApprovalRequest): Promise<ApprovalResult> {
    const { signal, onAnswered, ...rest } = req;
    if (signal?.aborted) return Promise.resolve("timeout");
    const timeoutMs = timeoutOf();
    const view: ApprovalView = { ...rest, id: newId(), expiresAt: now() + timeoutMs };
    let presented: PresentedApproval;
    try {
      presented = deps.present(view);
    } catch {
      return Promise.resolve("deny");
    }
    return new Promise<ApprovalResult>((resolve) => {
      let settled = false;
      const onAbort = () => settle("timeout");
      const settle = (d: ApprovalResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        presented.close();
        resolve(d);
      };
      const timer = setTimeout(() => settle("timeout"), timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      presented.answer.then(
        (a) => {
          if (!settled && a) onAnswered?.(presented.via?.() ?? "mac");
          if (a === "allow_always" && !req.allowAlways) settle("allow");
          else settle(a ?? "deny"); // window closed → deny
        },
        () => settle("deny"),
      );
    });
  };
}

// ---------- "always" rules ----------

export interface AlwaysRule {
  id: string;
  agent_id: string;
  agent_name: string;
  class: AlwaysClass;
  /** write: a folder realpath (covers its subfolders). browser: an origin (exact match). */
  scope: string;
  /** Display text, e.g. "in ~/Documents" or "on https://shopify.com". */
  label: string;
  created_at: string;
}

/** True when `rule` covers (agentId, cls, scope). */
export function ruleCovers(rule: AlwaysRule, agentId: string, cls: AlwaysClass, scope: string, caseInsensitive: boolean): boolean {
  if (rule.agent_id !== agentId || rule.class !== cls) return false;
  if (cls === "write") return isInside(scope, rule.scope, caseInsensitive);
  return rule.scope === scope;
}

export function isCovered(rules: readonly AlwaysRule[], agentId: string, cls: AlwaysClass, scope: string, caseInsensitive: boolean): boolean {
  return rules.some((r) => ruleCovers(r, agentId, cls, scope, caseInsensitive));
}

export interface RuleStore {
  list(): AlwaysRule[];
  add(rule: Omit<AlwaysRule, "id" | "created_at">): AlwaysRule;
  revoke(id: string): boolean;
  clear(): void;
}

/** In-memory rules plus a persistence callback (the caller writes them to state.json). */
export function createRuleStore(initial: readonly AlwaysRule[], persist: (rules: AlwaysRule[]) => void, now: () => number = Date.now): RuleStore {
  let rules = [...initial];
  let n = 0;
  const save = () => persist([...rules]);
  return {
    list: () => [...rules],
    add(r) {
      const rule: AlwaysRule = { ...r, id: `rule-${now().toString(36)}-${(++n).toString(36)}`, created_at: new Date(now()).toISOString() };
      rules.push(rule);
      save();
      return rule;
    },
    revoke(id) {
      const before = rules.length;
      rules = rules.filter((r) => r.id !== id);
      if (rules.length === before) return false;
      save();
      return true;
    },
    clear() {
      rules = [];
      save();
    },
  };
}

/** How an approval was settled, for the activity log ("…-remotely": answered from the web or a phone). */
export type DecisionLog = "asked" | "allowed-by-rule" | "not-asked" | "declined" | "timeout" | "allowed-remotely" | "declined-remotely";

export interface ApproveResult {
  outcome: ToolApprovalOutcome;
  decision: DecisionLog;
}

export interface CallIdentity {
  agentId: string;
  agentName: string;
  tool: string;
}

export interface ToolApproverDeps {
  ask: RequestApproval;
  rules: RuleStore;
  /** The owner's "Ask before agents act" switch; false allows everything here without a prompt. */
  askFirst?: () => boolean;
  caseInsensitive?: boolean;
  /** Label stored with a rule for one scope (a move stores two rules). Defaults to the request's label. */
  labelFor?: (cls: AlwaysClass, scope: string) => string;
}

export type ToolApprover = (who: CallIdentity, req: ToolApprovalRequest, signal?: AbortSignal) => Promise<ApproveResult>;

export function createToolApprover(deps: ToolApproverDeps): ToolApprover {
  const ci = deps.caseInsensitive ?? process.platform === "darwin";
  return async (who, req, signal) => {
    if (deps.askFirst?.() === false) return { outcome: "allow", decision: "not-asked" };
    const always = req.always;
    const scopes = always ? [always.scope, ...(always.alsoScope !== undefined ? [always.alsoScope] : [])] : [];
    if (always && scopes.every((s) => isCovered(deps.rules.list(), who.agentId, always.class, s, ci))) {
      return { outcome: "allow", decision: "allowed-by-rule" };
    }
    // Hidden characters are marked, and what holds one is asked about every time.
    const name = visibleLine(who.agentName);
    const action = visibleLine(req.action);
    const summary = visibleLine(req.summary);
    const detail = req.detail !== undefined ? visibleText(req.detail) : undefined;
    const label = always ? visibleLine(always.label) : undefined;
    const offerAlways = always !== undefined && always.offer !== false && ![name, action, summary, detail, label].some((v) => v?.hidden);
    let via = "mac";
    const answer = await deps.ask({
      agentName: name.text,
      agentId: who.agentId,
      onAnswered: (v) => {
        via = v;
      },
      tool: who.tool,
      action: action.text,
      summary: summary.text,
      ...(detail !== undefined ? { detail: detail.text } : {}),
      allowAlways: offerAlways,
      ...(offerAlways ? { alwaysLabel: label!.text } : {}),
      ...(signal ? { signal } : {}),
    });
    const remote = via !== "mac";
    if (answer === "timeout") return { outcome: "timeout", decision: "timeout" };
    if (answer === "deny") return { outcome: "deny", decision: remote ? "declined-remotely" : "declined" };
    if (answer === "allow_always" && always && offerAlways) {
      for (const scope of scopes) {
        if (isCovered(deps.rules.list(), who.agentId, always.class, scope, ci)) continue;
        const label = scopes.length > 1 && deps.labelFor ? deps.labelFor(always.class, scope) : always.label;
        deps.rules.add({ agent_id: who.agentId, agent_name: who.agentName, class: always.class, scope, label });
      }
    }
    return { outcome: "allow", decision: remote ? "allowed-remotely" : "asked" };
  };
}
