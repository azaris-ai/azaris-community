import { ApiError } from "@/lib/api";

// Review queue: the agent drafts, the owner decides. Each app reads the items
// and sends the decisions in its own review-api.ts.

export type ReviewItemStatus =
  | "pending"
  | "revising"
  | "queued"
  | "sending"
  | "sent"
  | "skipped"
  | "stale"
  | "failed"
  | "expired";

export interface ReviewButton {
  id: string;
  label: string;
  kind: "send" | "skip" | "revise";
}

export interface ReviewWorkflow {
  id: string;
  agent_id: string;
  name: string;
  source_kind: string;
  source_ref: string;
  instructions: string;
  action_kind: string;
  buttons: ReviewButton[];
  revise_presets: string[];
  send_policy: "review" | "auto";
  schedule: string;
  cron_job_id?: string;
  status: "active" | "paused" | "archived";
  created_at: string;
  updated_at: string;
}

export interface ReviewContextEntry {
  label: string;
  text: string;
  url?: string;
}

export interface ReviewDecision {
  action: "send" | "skip" | "revise";
  button?: string;
  by: string;
  at: string;
  reason?: string;
  instruction?: string;
  version: number;
  /** Where the owner decided: "azaris", or the channel the agent mirrors
   * the item to ("telegram"); "agent" when the agent closed it itself. */
  via?: string;
  actor?: string;
  /** Addresses not on the conversation the owner confirmed with this Send. */
  confirmed_recipients?: string[];
}

/** One address a send goes to, checked against the real conversation. */
export interface ReviewRecipient {
  address: string;
  field: "to" | "cc" | "bcc";
  /** Already on the thread (From, To, Cc or Reply-To of one of its messages). */
  on_thread: boolean;
}

/** GET review/items/{id}/recipients: who the send goes to, and which of
 * those addresses the conversation doesn't have. */
export interface ReviewRecipientCheck {
  recipients: ReviewRecipient[];
  new: string[];
}

export interface ReviewItem {
  id: string;
  workflow_id: string;
  workflow_name?: string;
  agent_id: string;
  external_key: string;
  title: string;
  sender_name: string;
  sender_ref: string;
  source_url?: string;
  original_text: string;
  original_hash: string;
  context: ReviewContextEntry[];
  summary: string;
  score?: number;
  draft: string;
  draft_version: number;
  /** Set by an app that keeps no numbered versions: whether the owner
   * changed this draft. */
  draft_edited?: boolean;
  action: { kind?: string; [key: string]: unknown };
  status: ReviewItemStatus;
  decision?: ReviewDecision;
  /** Who it goes to, when the item itself says so and nothing has to be looked up. */
  recipients?: ReviewRecipientCheck;
  result?: { error?: string; message_id?: string; url?: string; outcome?: string; note?: string; [key: string]: unknown };
  stale_reason?: string;
  session_key?: string;
  send_after?: string;
  created_at: string;
  updated_at: string;
  decided_at?: string;
  sent_at?: string;
}

export interface ReviewVersion {
  id: string;
  item_id: string;
  version: number;
  draft: string;
  source: "agent" | "user";
  instruction?: string;
  created_at: string;
}

export interface ReviewRun {
  id: string;
  workflow_id: string;
  checked: number;
  surfaced: number;
  handled: number;
  note?: string;
  created_at: string;
}

export interface ReviewSummary {
  pending: number;
  by_workflow: { workflow_id: string; name: string; pending: number }[];
  done_today: number;
  last_run?: ReviewRun;
}

export type ReviewDecideAction = "send" | "skip" | "revise" | "undo" | "retry";

export interface ReviewDecideInput {
  action: ReviewDecideAction;
  draft_version?: number;
  button?: string;
  reason?: string;
  instruction?: string;
  immediate?: boolean;
  /** The flagged new addresses the owner confirmed for this Send. */
  confirm_recipients?: string[];
}

/** Statuses the open list holds: in flight, or waiting on the owner. A
 * failed send waits under Needs you to be sent again. */
export const OPEN_STATUSES: ReadonlySet<ReviewItemStatus> = new Set([
  "pending",
  "revising",
  "stale",
  "queued",
  "sending",
  "failed",
]);

/** The server's lists: open (Needs you and In queue), done (finished in
 * the last 24 hours) and archived (finished before that). */
export type ReviewListStatus = "open" | "done" | "archived";

export function isOpenItem(item: ReviewItem): boolean {
  return OPEN_STATUSES.has(item.status);
}

/** The Review tab's three lists: waiting on the owner, being sent, closed. */
export type ReviewView = "needs" | "queue" | "done";

/** Approved and on its way: the Undo window, then the send itself. */
export function inQueue(item: ReviewItem): boolean {
  return item.status === "queued" || item.status === "sending";
}

/** The addresses a Send was refused for (409 new_recipients): not on the
 * conversation and not confirmed. Null for any other error. */
export function newRecipientsFrom(err: unknown): string[] | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  const body = err.body as { code?: unknown; new_recipients?: unknown } | null;
  if (!body || body.code !== "new_recipients" || !Array.isArray(body.new_recipients)) return null;
  return body.new_recipients.filter((a): a is string => typeof a === "string");
}

/** Whether the item's send has recipients to check: not for sources the
 * agent posts to itself or items with nothing to send (the app's
 * ReviewItem.mayHaveRecipients). */
export function mayHaveRecipients(item: ReviewItem): boolean {
  return Boolean(item.recipients) || (!marksDoneOnly(item) && !agentPosts(item));
}

/** Send hands the item to the agent: Skool through its browser, agent_send
 * with the connected tool its action names (the app's ReviewItem.agentPosts). */
export function agentPosts(item: ReviewItem): boolean {
  const kind = item.action?.kind;
  return kind === "skool_dm" || kind === "skool_comment" || kind === "agent_send";
}

/** An agent_send tool that hands the item to another of the owner's
 * agents: MESSAGE_AGENT under any runtime's prefix
 * (mcp__azaris_agents__MESSAGE_AGENT). Mirrors reviewqueue.IsAgentHandoffTool. */
export function isAgentHandoffTool(tool: string): boolean {
  const t = tool.trim().toUpperCase();
  if (!t.endsWith("MESSAGE_AGENT")) return false;
  const rest = t.slice(0, -"MESSAGE_AGENT".length);
  return rest === "" || rest.endsWith("_") || rest.endsWith(".");
}

/** Where Send delivers the item, by name: a hand-off names the agent it
 * goes to (its id when that isn't one of the owner's agents), another
 * agent_send its `to`, anything else the person who wrote. Not the
 * sender for an agent_send: that names the wrong one for a task handed to
 * an agent. agentName resolves an agent id. */
export function sendTarget(item: ReviewItem, agentName?: (id: string) => string | undefined): { label: string; handoff: boolean } {
  const action = item.action;
  if (action?.kind === "agent_send") {
    const to = typeof action.to === "string" ? action.to.trim() : "";
    const tool = typeof action.tool === "string" ? action.tool : "";
    if (isAgentHandoffTool(tool)) return { label: (to && agentName?.(to)) || to || "another agent", handoff: true };
    if (to) return { label: to, handoff: false };
  }
  return { label: item.sender_name || item.sender_ref || "them", handoff: false };
}

/** Send on this item sends nothing: its action is none, so the button
 * says Mark done. The app's ReviewItem.marksDoneOnly. */
export function marksDoneOnly(item: ReviewItem): boolean {
  const kind = item.action?.kind ?? "";
  return kind === "" || kind === "none";
}

/** A Send that only marked the item done: the server's result says kind
 * none, the status is still sent. Never shown as Sent. A none item the
 * agent claimed and reported posted (reported_by agent, from a
 * mirror in another channel) was sent, and reads Sent. */
export function markedDone(item: ReviewItem): boolean {
  return item.status === "sent" && item.result?.kind === "none" && item.result?.reported_by !== "agent";
}

/** The item's chip: REVIEW_STATUS_LABELS, but Done for an item that was
 * only marked done. */
export function reviewStatusLabel(item: ReviewItem): string {
  return markedDone(item) ? "Done" : REVIEW_STATUS_LABELS[item.status];
}

/** The flagged addresses a Send has to ask about first: every address the
 * check found off the thread that confirm doesn't already cover. Empty
 * means send. */
export function recipientsToConfirm(check: ReviewRecipientCheck | null | undefined, confirm?: string[]): string[] {
  const ok = new Set((confirm ?? []).map((a) => a.trim().toLowerCase()));
  return (check?.new ?? []).filter((a) => !ok.has(a.toLowerCase()));
}

/** The second confirm before a send to someone new; the iPhone and Mac
 * apps use the same words (ReviewItemView.swift). */
export function newRecipientsConfirmText(addresses: string[]): { title: string; body: string } {
  const verb = addresses.length === 1 ? "isn't" : "aren't";
  return {
    title: "Send to someone new?",
    body: `${addresses.join(", ")} ${verb} on this conversation. Only send if you meant to add them.`,
  };
}

/** Human labels for the item statuses (the Done list's chips). */
export const REVIEW_STATUS_LABELS: Record<ReviewItemStatus, string> = {
  pending: "Needs you",
  revising: "Revising",
  queued: "Sending",
  sending: "Sending",
  sent: "Sent",
  skipped: "Not sent",
  stale: "New reply",
  failed: "Failed",
  expired: "Expired",
};
