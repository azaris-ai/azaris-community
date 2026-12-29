import { api } from "@/lib/api";
import type { ChatSessionSummary } from "@/lib/types";

// The composer's Effort pill: one conversation at a reasoning effort of its
// own, with no restart, while the agent's effort (Settings → AI model →
// Effort) stays as it is for its other chats, channels and routines. The
// server keeps the choice on the conversation (chat_sessions.reasoning_effort,
// PATCH .../sessions/{key} {chat_effort}) and sends it with every text turn
// there. A new chat has no row to PATCH until its first message, so a pick
// made before then waits here and rides that message (createRun's
// chat_effort), as "This chat only" models do (chat-model.ts).

export type Effort = "low" | "medium" | "high" | "xhigh" | "max" | "persistent";

export const EFFORTS: { value: Effort; label: string; hint: string }[] = [
  { value: "low", label: "Low", hint: "Quickest, for simple asks" },
  { value: "medium", label: "Medium", hint: "The default" },
  { value: "high", label: "High", hint: "Thinks longer on hard work" },
  { value: "xhigh", label: "Extra high", hint: "Deepest, slowest" },
  { value: "max", label: "Max", hint: "Everything the model has" },
  // For one chat only, never an agent's own effort. Its hint names the
  // limits the server sets: persistentCost.
  { value: "persistent", label: "Persistent", hint: "Works on one request for hours" },
];

/** The levels a picker offers: Max only on a model that has it
 * (PickerModel.max_effort), or while it is already chosen. Persistent only
 * where the chat can run it (PickerModel.persistent). */
export function offeredEfforts(maxAvailable: boolean, current: string | undefined, persistentAvailable = false) {
  return EFFORTS.filter((e) =>
    e.value === "persistent" ? persistentAvailable : e.value !== "max" || maxAvailable || current === "max",
  );
}

/** The effort a chat's next message really goes out at: its own pick, or ""
 * for the agent's. Persistent picked before the model or the connection
 * changed to one without it is passed over, as the server does. */
export function sentChatEffort(chosen: string, persistentAvailable: boolean): string {
  return chosen === "persistent" && !persistentAvailable ? "" : chosen;
}

/** Where the server stops one message on Persistent. 0 is no limit. */
export interface PersistentLimits {
  hours: number;
  plan_percent: number;
}

/** "Up to 8 hours". With no limit of ours, OpenAI's own 24 is what stops it. */
export function persistentHours(limits: PersistentLimits | undefined): string {
  const hours = limits?.hours || 24;
  return `Up to ${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** What one message on Persistent can take, said before it is picked. */
export function persistentCost(limits: PersistentLimits | undefined): string {
  const plan = limits?.plan_percent ? `up to ${limits.plan_percent}%` : "all";
  return `Works on one request for ${persistentHours(limits).toLowerCase()}. Can use ${plan} of your weekly ChatGPT plan.`;
}

export function effortLabel(effort: string | undefined): string {
  return EFFORTS.find((e) => e.value === effort)?.label ?? "Medium";
}

/** The agent's effort as the pill shows it: "" (the default) is medium. An
 * agent is never on Persistent. */
export function agentEffort(stored: string | undefined): Effort {
  return stored !== "persistent" && EFFORTS.some((e) => e.value === stored) ? (stored as Effort) : "medium";
}

type Listener = () => void;
/** Picks for conversations the server doesn't list yet: a level, or "" for
 * the agent's effort. */
const pending = new Map<string, string>();
const listeners = new Set<Listener>();
const keyOf = (agentId: string, sessionKey: string) => `${agentId}/${sessionKey}`;

export function subscribePendingChatEffort(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function pendingChatEffort(agentId: string, sessionKey: string): string | undefined {
  return pending.get(keyOf(agentId, sessionKey));
}

export function setPendingChatEffort(agentId: string, sessionKey: string, effort: string | undefined): void {
  const key = keyOf(agentId, sessionKey);
  if (effort === undefined) pending.delete(key);
  else pending.set(key, effort);
  listeners.forEach((fn) => fn());
}

/** What a turn's start carries: the pick made before the conversation
 * existed, if any ("default" when it was set back to the agent's). */
export function chatEffortRunField(agentId: string, sessionKey: string): { chat_effort?: string } {
  const effort = pendingChatEffort(agentId, sessionKey);
  if (effort === undefined) return {};
  return { chat_effort: effort || "default" };
}

/** A refused start (a plan lock on Azaris AI, an unknown level) drops the
 * waiting pick, so the next message goes out at the agent's effort. */
export function isChatEffortRefusal(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { code?: unknown; feature?: unknown; error?: unknown };
    if ((parsed.code === "plan_locked" || parsed.code === "trial_locked") && parsed.feature === "models") return true;
    return typeof parsed.error === "string" && parsed.error.startsWith("effort must be");
  } catch {
    return false;
  }
}

/** Saves a listed conversation's effort; "" puts it back on the agent's. */
export function saveChatEffort(agentId: string, sessionKey: string, effort: string) {
  return api<{ chat_effort?: string }>(
    `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionKey)}`,
    { method: "PATCH", body: JSON.stringify({ chat_effort: effort || "default" }) },
  );
}

/** The conversation's own effort, or "" when it follows the agent: a pick
 * waiting in this tab wins over what the server listed. */
export function effectiveChatEffort(
  listed: Pick<ChatSessionSummary, "chat_effort"> | undefined,
  waiting: string | undefined,
): string {
  if (waiting !== undefined) return waiting;
  return listed?.chat_effort ?? "";
}
