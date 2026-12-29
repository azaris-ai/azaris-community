// The secret card: the agent asked for a password or key, and the reply shows
// a password box. What the owner types goes from SecretRequestCard straight to
// where it is kept (lib/secret-answer.ts). It never goes through the chat
// message path, is never kept in a draft, and never comes back.

export type SecretRequestStatus = "pending" | "provided" | "declined" | "expired" | "cancelled";

export interface SecretRequest {
  /** The platform's request id (the card's key and its answer URL). */
  requestId: string;
  runId: string;
  label: string;
  reason: string;
  /** An http(s) page where the key is made; the card's Open button. */
  url?: string;
  placeholder?: string;
  /** For the agent's own scripts (purpose custom:<name>): they can read it,
   * so the card doesn't say the agent never sees it. */
  forScripts?: boolean;
  status: SecretRequestStatus;
}

const STATUSES: readonly SecretRequestStatus[] = ["pending", "provided", "declined", "expired", "cancelled"];

/** The frame's fields this module reads (a "secret_request" chunk). */
export interface SecretRequestChunk {
  type?: string;
  status?: string;
  runId?: unknown;
  requestId?: unknown;
  label?: unknown;
  reason?: unknown;
  url?: unknown;
  placeholder?: unknown;
  forScripts?: unknown;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** The link, only when it is a plain http(s) page. */
export function secretRequestUrl(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const u = new URL(raw);
    return (u.protocol === "https:" || u.protocol === "http:") && u.host ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Folds one "secret_request" frame into a turn's cards: a pending frame adds
 * (or refreshes) the card, any other status settles it. A status for a card
 * this turn never showed is ignored.
 */
export function applySecretRequestChunk(
  cards: readonly SecretRequest[] | undefined,
  chunk: SecretRequestChunk,
): SecretRequest[] | undefined {
  const requestId = str(chunk.requestId);
  const status = STATUSES.find((s) => s === chunk.status);
  if (!requestId || !status) return cards ? [...cards] : cards;
  const list = [...(cards ?? [])];
  const i = list.findIndex((c) => c.requestId === requestId);
  if (status === "pending") {
    const runId = str(chunk.runId);
    if (!runId) return list;
    const card: SecretRequest = {
      requestId,
      runId,
      label: str(chunk.label) || "A password or key",
      reason: str(chunk.reason),
      url: secretRequestUrl(chunk.url),
      placeholder: str(chunk.placeholder) || undefined,
      forScripts: chunk.forScripts === true || undefined,
      // A replayed pending frame never reopens a card already settled.
      status: i >= 0 ? list[i].status : "pending",
    };
    if (i >= 0) list[i] = card;
    else list.push(card);
    return list;
  }
  if (i < 0) return list;
  list[i] = { ...list[i], status };
  return list;
}

/** The turn ended: a card still waiting can't be answered any more. */
export function closeSecretRequests(cards: readonly SecretRequest[] | undefined): SecretRequest[] | undefined {
  if (!cards?.some((c) => c.status === "pending")) return cards as SecretRequest[] | undefined;
  return cards.map((c) => (c.status === "pending" ? { ...c, status: "cancelled" as const } : c));
}

export function hasPendingSecretRequest(cards: readonly SecretRequest[] | undefined): boolean {
  return !!cards?.some((c) => c.status === "pending");
}

/** What became of an answer (lib/secret-answer.ts sends it). */
export type SecretAnswerResult =
  | { ok: true; status: SecretRequestStatus }
  | { ok: false; error: string; status?: SecretRequestStatus };

/** The secret card a voice turn waits on: the newest one still pending on a
 * streaming reply. Voice draws it over the cockpit (the transcript is a closed
 * drawer there) and never listens for an answer. */
export function pendingSecretRequest(
  messages: readonly { role: string; streaming?: boolean; secretRequests?: SecretRequest[] }[],
): SecretRequest | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant" || !m.streaming) continue;
    const cards = m.secretRequests ?? [];
    for (let j = cards.length - 1; j >= 0; j--) if (cards[j].status === "pending") return cards[j];
    return null;
  }
  return null;
}

/** What the voice says when a secret card arrives: short, pointing at the
 * box. It never invites the owner to say the secret, and the voice keeps the
 * microphone shut while the card waits. */
export function secretVoicePrompt(request: Pick<SecretRequest, "label">): string {
  const label = request.label.trim().replace(/[.!?\s]+$/, "");
  const what = label && label !== "A password or key" ? label : "a password or key";
  return `I need ${what}. I've put a secure box on screen. Please type it there; don't say it out loud.`;
}

/** The voice bar's line while a secret card waits. */
export const SECRET_VOICE_ACTIVITY = "Waiting for you — type it in the box on screen";
