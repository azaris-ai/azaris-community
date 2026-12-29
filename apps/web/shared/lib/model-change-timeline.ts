/**
 * Interleaves an agent's model-change log into a conversation's messages for
 * the "Switched to X" divider. A divider marks the model a message actually
 * ran on, not the moment of the switch: it sits right before the first
 * owner-sent message after one or more changes, named for the latest of
 * them. Switches with no send between
 * them collapse into that one divider; a switch undone before anything is
 * sent (back to the model already shown) leaves no trace; a switch with
 * nothing sent after it yet shows nothing — there is no "pending" divider
 * at the bottom of a chat. This is a pure display rule over the stored log,
 * so it applies the same way to history already on disk as to a switch made
 * seconds ago.
 *
 * A change at or before the conversation's first loaded message only seeds
 * the assumed prior model (so a later switch back to it still shows
 * nothing) rather than ever showing its own divider: there is nothing above
 * it to contrast, and an app's paged fetch only has its latest messages
 * loaded at first — an older switch resurfaces on its own once scrolling up
 * loads the page it belongs above.
 */

/** One persisted switch (GET …/sessions/{key}'s `model_changes`). */
export interface ModelChangeEntry {
  /** What the model picker and the agent's own answer call the model it
   * switched to : "Claude Fable 5", "Azaris AI
   * Standard", … */
  label: string;
  /** Epoch ms. */
  at: number;
}

export type ChatTimelineItem<M> =
  | { kind: "message"; message: M }
  | { kind: "model-change"; label: string; at: number };

/** The two things this needs from a message: when it was sent, and whether
 * it's the owner's own (only an owner send can anchor a divider — a reply
 * or a system row never does). Every ChatMessage carries both. */
export interface TimedMessage {
  at?: number;
  role?: string;
}

/** `GET …/sessions/{key}`'s `model_changes` field, as the server sends it. */
export interface StoredModelChange {
  label: string;
  created_at: string;
}

/**
 * Stored changes as timeline entries, oldest first (the order the server
 * already returns them in — ListForAgent sorts by created_at). A malformed
 * timestamp or an unlabeled row is dropped rather than sorted wrong.
 */
export function storedModelChanges(list: StoredModelChange[] | undefined): ModelChangeEntry[] {
  return (list ?? [])
    .map((c) => ({ label: c.label, at: Date.parse(c.created_at) }))
    .filter((c) => c.label && Number.isFinite(c.at));
}

export function buildChatTimeline<M extends TimedMessage>(
  messages: M[],
  changes: ModelChangeEntry[] | undefined,
): ChatTimelineItem<M>[] {
  if (!messages.length) return [];
  const sorted = (changes ?? []).slice().sort((a, b) => a.at - b.at);
  const firstAt = messages[0].at ?? Number.POSITIVE_INFINITY;

  let ci = 0;
  // Changes before the loaded window never get their own divider, but the
  // latest of them is the model already "in effect" entering it — so a
  // switch back to it within the window still shows nothing.
  let lastShown: string | undefined;
  while (ci < sorted.length && sorted[ci].at <= firstAt) {
    lastShown = sorted[ci].label;
    ci++;
  }

  let pending: ModelChangeEntry | undefined;
  const items: ChatTimelineItem<M>[] = [];
  for (const message of messages) {
    const at = message.at ?? Number.POSITIVE_INFINITY;
    while (ci < sorted.length && sorted[ci].at <= at) {
      pending = sorted[ci];
      ci++;
    }
    if (message.role === "user") {
      if (pending && pending.label !== lastShown) {
        items.push({ kind: "model-change", label: pending.label, at: pending.at });
        lastShown = pending.label;
      }
      pending = undefined;
    }
    items.push({ kind: "message", message });
  }
  return items;
}
