// What a conversation is made of, as the chat draws it.

import type { SecretRequest } from "@/lib/secret-requests";

export type ChatRole = "user" | "assistant" | "info";


export type ToolCallStatus = "running" | "completed";

export interface DelegatedTask {
  id: string;
  goal?: string;
  status: "running" | "completed" | "failed" | "timeout" | "interrupted" | "unknown";
  summary?: string;
  durationSeconds?: number;
}

/** One line of the task list the agent keeps while it works. */
export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
}

/** A single tool invocation surfaced by Hermes' tool-progress events. */
export interface ToolCall {
  /** Stable id (Hermes toolCallId) used to upsert running → completed. */
  id: string;
  tool: string;
  emoji?: string;
  label?: string;
  status: ToolCallStatus;
  /** It is over and didn't work. */
  failed?: boolean;
  /**
   * How much of the reply had streamed when the call began. Lets the
   * bubble slot the call back between the sentences around it, the way
   * the work actually happened. Absent on transcripts saved before the
   * field existed: those render at the top, as they always did.
   */
  at?: number;
  /** Arrival number within the turn: orders events that share an `at`
   * (a thought, then the tool it led to) the way they happened. */
  seq?: number;
}

/**
 * A stretch of the model's reasoning as it streamed — Codex's reasoning
 * summaries, a thinking model's thoughts. One per burst between tool calls
 * or text, so the turn reads thought → tools → thought, as it happened.
 */
export interface Thought {
  id: string;
  text: string;
  /** Stream offset when the burst began (see ToolCall.at). */
  at?: number;
  seq?: number;
}

export type ApprovalChoice = "once" | "session" | "always" | "deny";

/**
 * A dangerous-command approval Hermes is blocked on. The run sits paused on
 * the machine until the customer answers (or approvals.gateway_timeout
 * passes), so the card must stay actionable mid-stream and after a reload.
 */
export interface ApprovalRequest {
  id: string;
  /** Platform run id the answer is posted to (/runs/{id}/approval). */
  runId: string;
  command: string;
  /** The safety check's own words ("script execution via heredoc"). */
  description: string;
  /** The platform's plain-words line for the command ("It will read the
   * notes it saved earlier."), when one could be written (cmdexplain). */
  explanation?: string;
  choices: ApprovalChoice[];
  status: "pending" | "responded";
  /** The words above can't tell all of it: the command shows from the start. */
  unclear?: boolean;
  /** What is asked for, when it isn't a command ("request"). */
  noun?: string;
  /** Nobody answered in time. */
  unanswered?: boolean;
  /** Set once answered — by this client or by approval.responded. */
  choice?: ApprovalChoice;
  /** Delivery failure; the card unlocks so the customer can retry. */
  error?: string;
  /** How much of the reply had streamed when the pause happened — the same
   * anchor tool calls use, so the card stays where the run stopped instead
   * of sinking below text that streams in after it is answered. */
  at?: number;
  seq?: number;
}

/**
 * A question the agent asked through Hermes' clarify tool (bridged on the
 * API-server platform). The run waits on the machine until the customer
 * answers or the wait expires; typing in the composer answers it too.
 */
export interface QuestionRequest {
  id: string;
  runId: string;
  /** Bridge id the answer is posted with (/runs/{id}/question). */
  questionId: string;
  question: string;
  /** Empty for an open-ended question. */
  options: string[];
  multiSelect: boolean;
  /** expired: the run ended before an answer arrived; the card lets go. */
  status: "pending" | "responded" | "expired";
  /** What this client sent, for the locked card. */
  answer?: string;
  error?: string;
  /** Stream offset when the question was asked (see ApprovalRequest.at). */
  at?: number;
  seq?: number;
}

export interface ChatMessage {
  /** What Copy takes, when the content carries more than its words. */
  copyText?: string;
  id: string;
  role: ChatRole;
  content: string;
  /** Tool activity surfaced by the runtime, keyed by toolCallId. */
  toolCalls?: ToolCall[];
  /** Server-gated activity for a finite run that joins its investigations. */
  longRunning?: boolean;
  tasks?: DelegatedTask[];
  /** The agent's own task list, as it stands (lib/plan.ts). */
  plan?: PlanItem[];
  /** The turn was cut off: the owner stopped it, or it failed. */
  cutOff?: boolean;
  /** Approval requests raised during this turn, oldest first. */
  approvals?: ApprovalRequest[];
  /** Questions the agent asked during this turn, oldest first. */
  questions?: QuestionRequest[];
  /** Password/key cards (REQUEST_SECRET), oldest first: statuses only,
   * never a value (lib/secret-requests.ts). */
  secretRequests?: SecretRequest[];
  /** Reasoning / thinking text, if the runtime emits it (every kind,
   * including Hermes' interim-text snapshots): a liveness signal. */
  reasoning?: string;
  /** The live reasoning bursts, in order, for display (see Thought). */
  thoughts?: Thought[];
  /** What arrived last while streaming: a new reasoning fragment joins the
   * open thought only while nothing else came in between. */
  lastEvent?: "text" | "tool" | "reasoning";
  /** Arrival counter behind ToolCall.seq / Thought.seq. */
  seq?: number;
  /** True while the assistant message is still streaming. */
  streaming?: boolean;
  /** What the owner might say next, offered as buttons under a finished
   * reply (lib/suggested-replies.ts). Live only: a reload shows none. */
  suggestions?: string[];
  /** Populated if the stream errored. */
  error?: string;
  /** Shown in place of "Working" while the turn waits on the agent itself
   * (a restart): the message sends when it's back. */
  notice?: string;
  /** A reply the platform continued by itself after a restart or a usage
   * limit (lib/chat-resume.ts): the short line shown above it. */
  resumed?: string;
  /** Epoch ms the message was sent (from created_at on restored history). */
  at?: number;
  /** How long the turn worked, for the folded steps' "Worked for 42s": the
   * live turn's own clock when it ends, a stored reply's gap from the
   * message it answered (reply-work.ts storedWorkSeconds). */
  workedSeconds?: number;
  /** Set on messages the platform wrote for the agent (agent updates): a
   * routine's output ("routine") or a MESSAGE_OWNER note ("agent"); the
   * bubble shows a header naming the routine and its fire time. */
  source?: "routine" | "agent" | string;
  routineName?: string;
  /** Epoch ms the routine fired, when known. */
  firedAt?: number;
  /** Business seats: who typed a user message (platform user id), from the
   * stored transcript; "" for a stored message with no sender recorded
   * (from before seats: the account owner's). Absent on the viewer's own
   * sends this session, which are theirs. */
  senderId?: string;
}

export interface QueuedMessage {
  id: string;
  text: string;
}
