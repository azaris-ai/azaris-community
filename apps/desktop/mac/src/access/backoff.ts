// Full-jitter exponential backoff: delay = random(0, min(cap, base·2^attempt)).

export const BACKOFF_BASE_MS = 1000;
export const BACKOFF_CAP_MS = 60_000;
/** After a 4409 (superseded) the old connection waits at least this long. */
export const SUPERSEDED_MIN_DELAY_MS = 60_000;

export function backoffCeiling(attempt: number, baseMs = BACKOFF_BASE_MS, capMs = BACKOFF_CAP_MS): number {
  const a = Math.max(0, Math.floor(attempt));
  // 2^a overflows to Infinity for large a; min() keeps it at the cap.
  return Math.min(capMs, baseMs * 2 ** Math.min(a, 30));
}

export function fullJitterDelay(
  attempt: number,
  random: () => number = Math.random,
  baseMs = BACKOFF_BASE_MS,
  capMs = BACKOFF_CAP_MS,
): number {
  return Math.floor(random() * backoffCeiling(attempt, baseMs, capMs));
}
