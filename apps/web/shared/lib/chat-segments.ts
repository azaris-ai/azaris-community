// An assistant turn as it happened: a thought, a batch of tool calls, a
// line of text, another thought — the order it was done in. Each
// event records how much of the reply had streamed when it began (`at`)
// and its arrival number (`seq`), which is enough to slot everything back
// between the sentences. Events with no `at` (older transcripts, before the
// field existed) sit at the top, as they always did.

import type {
  ApprovalRequest,
  QuestionRequest,
  Thought,
  ToolCall,
} from "@/lib/chat-types";

export type ChatSegment =
  | { kind: "text"; text: string }
  | { kind: "tools"; calls: ToolCall[] }
  | { kind: "thought"; thought: Thought }
  | { kind: "approval"; approval: ApprovalRequest }
  | { kind: "question"; question: QuestionRequest };

export function splitByToolCalls(
  content: string,
  calls: ToolCall[] | undefined,
  approvals?: ApprovalRequest[],
  questions?: QuestionRequest[],
  thoughts?: Thought[],
): ChatSegment[] {
  // Approvals and questions slot in by the same anchor as tool calls. One
  // without an anchor (older transcripts) sits after everything, as before.
  // Among events at the same anchor, arrival order (`seq`) wins when both
  // sides have it; otherwise tools, then approvals, questions, thoughts.
  type Ev = {
    at: number;
    seq?: number;
    call?: ToolCall;
    approval?: ApprovalRequest;
    question?: QuestionRequest;
    thought?: Thought;
    order: number;
  };
  const events: Ev[] = [
    ...(calls ?? []).map((c, order) => ({ at: c.at ?? 0, seq: c.seq, call: c, order })),
    ...(approvals ?? []).map((a, order) => ({ at: a.at ?? Number.MAX_SAFE_INTEGER, seq: a.seq, approval: a, order: 1_000_000 + order })),
    ...(questions ?? []).map((q, order) => ({ at: q.at ?? Number.MAX_SAFE_INTEGER, seq: q.seq, question: q, order: 2_000_000 + order })),
    ...(thoughts ?? []).map((th, order) => ({ at: th.at ?? 0, seq: th.seq, thought: th, order: 3_000_000 + order })),
  ].sort((x, y) => {
    if (x.at !== y.at) return x.at - y.at;
    if (x.seq !== undefined && y.seq !== undefined) return x.seq - y.seq;
    return x.order - y.order;
  });
  const out: ChatSegment[] = [];
  let cursor = 0;
  let i = 0;
  const clamp = (at: number) => Math.min(Math.max(at, cursor), content.length);
  while (i < events.length) {
    const at = clamp(events[i].at);
    if (at > cursor) out.push({ kind: "text", text: content.slice(cursor, at) });
    cursor = at;
    if (events[i].approval) {
      out.push({ kind: "approval", approval: events[i].approval as ApprovalRequest });
      i++;
      continue;
    }
    if (events[i].question) {
      out.push({ kind: "question", question: events[i].question as QuestionRequest });
      i++;
      continue;
    }
    if (events[i].thought) {
      out.push({ kind: "thought", thought: events[i].thought as Thought });
      i++;
      continue;
    }
    // Consecutive tool calls at one anchor form a batch — but only while
    // nothing else (a thought) arrived between them.
    const batch: ToolCall[] = [];
    while (i < events.length && events[i].call && clamp(events[i].at) === at) {
      batch.push(events[i].call as ToolCall);
      i++;
    }
    out.push({ kind: "tools", calls: batch });
  }
  if (cursor < content.length) out.push({ kind: "text", text: content.slice(cursor) });
  return out;
}

/**
 * The activity trace: consecutive thought and tool segments belong to one
 * timeline (drawn with a shared rail), while text, approvals and questions
 * stand on their own between them.
 */
export type SegmentGroup =
  | { kind: "trace"; items: Extract<ChatSegment, { kind: "tools" | "thought" }>[] }
  | { kind: "one"; segment: ChatSegment };

export function groupTrace(segments: ChatSegment[]): SegmentGroup[] {
  const out: SegmentGroup[] = [];
  for (const seg of segments) {
    if (seg.kind === "tools" || seg.kind === "thought") {
      const last = out[out.length - 1];
      if (last && last.kind === "trace") {
        last.items.push(seg);
      } else {
        out.push({ kind: "trace", items: [seg] });
      }
      continue;
    }
    out.push({ kind: "one", segment: seg });
  }
  return out;
}
