import { api } from "@/lib/api";
import { rowProvider, type PickerModel, type PickerModels } from "@/lib/model-picker";
import type { ChatSessionSummary } from "@/lib/types";

// "This chat only": one conversation on a model of its own, while the
// agent's default (and its routines) stay put. The server keeps the choice on
// the conversation (chat_sessions.model_override, PATCH .../sessions/{key}
// {chat_model}) and sends it with every turn there. A new chat has no row to
// PATCH until its first message, so a pick made before then waits here and
// rides that message (createRun's chat_model). v1 offers only the agent's
// current connection.

type Listener = () => void;

/** Picks made in this tab for conversations the server doesn't list yet:
 * a model id, or "" for the agent's model. */
const pending = new Map<string, string>();
const listeners = new Set<Listener>();

function pendingKey(agentId: string, sessionKey: string): string {
  return `${agentId}/${sessionKey}`;
}

export function subscribePendingChatModel(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The pick waiting for this conversation's first message, "" for the
 * agent's model, or undefined when nothing was picked here. */
export function pendingChatModel(agentId: string, sessionKey: string): string | undefined {
  return pending.get(pendingKey(agentId, sessionKey));
}

/** Holds (or with undefined, forgets) a pick for a conversation. */
export function setPendingChatModel(agentId: string, sessionKey: string, model: string | undefined): void {
  const key = pendingKey(agentId, sessionKey);
  if (model === undefined) pending.delete(key);
  else pending.set(key, model);
  listeners.forEach((fn) => fn());
}

/** What a turn's start carries for its conversation's model: the pick
 * made before the conversation existed, if any. Sent with every message
 * until the picker is used again (the server stores the same pair). */
export function chatModelRunField(agentId: string, sessionKey: string): { chat_model?: string } {
  const model = pendingChatModel(agentId, sessionKey);
  return model ? { chat_model: model } : {};
}

/** A refused start ("not on this connection", a plan lock) drops the
 * waiting pick, so the next message goes out on the agent's model. */
export function isChatModelRefusal(body: string): boolean {
  try {
    const code = (JSON.parse(body) as { code?: unknown }).code;
    return code === "chat_model_not_offered" || code === "chat_model_plan_locked";
  } catch {
    return false;
  }
}

/** Saves a listed conversation's model; "" puts it back on the agent's. */
export function saveChatModel(agentId: string, sessionKey: string, model: string) {
  return api<{ chat_model?: string; chat_model_provider?: string }>(
    `/api/agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionKey)}`,
    { method: "PATCH", body: JSON.stringify({ chat_model: model }) },
  );
}

/** The conversation's own model id, or "" when it follows the agent: a pick
 * waiting in this tab wins over what the server listed, and a stored pick
 * on a connection the agent no longer runs is ignored, as the server does. */
export function effectiveChatModel(
  data: Pick<PickerModels, "provider">,
  listed: Pick<ChatSessionSummary, "chat_model" | "chat_model_provider"> | undefined,
  waiting: string | undefined,
): string {
  if (waiting !== undefined) return waiting;
  if (!listed?.chat_model) return "";
  if (listed.chat_model_provider && listed.chat_model_provider !== data.provider) return "";
  return listed.chat_model;
}

/** The rows "This chat only" offers: the agent's current connection only. */
export function chatModelRows(data: PickerModels): PickerModel[] {
  return data.models.filter((m) => rowProvider(m, data) === data.provider);
}

/** The row a conversation runs on: its own model's, or the agent's. Only on
 * the connection in use: the same model can also be listed on another. */
export function runningModelRow(
  data: PickerModels,
  listed: Pick<ChatSessionSummary, "chat_model" | "chat_model_provider"> | undefined,
  waiting: string | undefined,
): PickerModel | undefined {
  const own = effectiveChatModel(data, listed, waiting);
  const row = chatModelRows(data).find((m) => m.id === (own || data.model));
  if (row || own) return row;
  return data.current?.id === data.model && rowProvider(data.current, data) === data.provider ? data.current : undefined;
}

/** The pill's words while a conversation has its own model. */
export function chatModelPill(name: string): string {
  return `${name} · this chat`;
}
