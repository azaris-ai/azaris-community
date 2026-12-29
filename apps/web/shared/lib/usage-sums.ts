// What an agent's sessions add up to, and the Usage page's daily chart as
// far as it is arithmetic.

export interface UsageSession {
  model?: string | null;
  /** The channel as the page names it. */
  channel: string;
  /** Tells two routines with one name apart. */
  routine?: string;
  /** One run of a routine, not a conversation. */
  run?: boolean;
  /** Said after its channel's count. */
  note?: string;
  /** In milliseconds. */
  startedAt?: number;
  input: number;
  output: number;
  /** In US dollars, at list prices. */
  cost: number;
}

export interface UsageSum {
  key: string;
  label: string;
  sessions: number;
  cost: number;
  tokens: number;
  run?: boolean;
  note?: string;
}

/** The daily chart's window. */
export const CHART_DAYS = 14;

// Days are the reader's own, not UTC's.
const dayKey = (at: Date) => [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

export function addUp(sessions: UsageSession[], now = new Date()) {
  const models = new Map<string, UsageSum>();
  const channels = new Map<string, UsageSum>();
  const days = new Map<string, { cost: number; tokens: number }>();
  for (let ago = CHART_DAYS - 1; ago >= 0; ago--) {
    days.set(dayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ago)), { cost: 0, tokens: 0 });
  }
  const put = (sums: Map<string, UsageSum>, key: string, label: string, s: UsageSession, more?: Partial<UsageSum>) => {
    const sum = sums.get(key);
    sums.set(key, {
      key,
      label,
      ...more,
      sessions: (sum?.sessions ?? 0) + 1,
      cost: (sum?.cost ?? 0) + s.cost,
      tokens: (sum?.tokens ?? 0) + s.input + s.output,
    });
  };
  let input = 0;
  let output = 0;
  let cost = 0;
  for (const s of sessions) {
    input += s.input;
    output += s.output;
    cost += s.cost;
    const model = s.model || "unknown";
    put(models, model, model, s);
    put(channels, `${s.channel}\n${s.routine ?? ""}`, s.channel, s, { run: s.run, note: s.note });
    const day = s.startedAt ? days.get(dayKey(new Date(s.startedAt))) : undefined;
    if (day) {
      day.cost += s.cost;
      day.tokens += s.input + s.output;
    }
  }
  return {
    count: sessions.length,
    input,
    output,
    tokens: input + output,
    cost,
    models: [...models.values()],
    channels: [...channels.values()],
    days: [...days].map(([day, sum]) => ({ day, ...sum })),
  };
}

export const formatTokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);

export const formatCost = (usd: number) => (usd === 0 ? "$0" : `$${usd.toFixed(usd < 0.01 ? 4 : usd < 1 ? 3 : 2)}`);

/** The top of the y axis: a round number at or above the busiest day (the
 * tallest bar fills between two thirds and all of the height), or 0 when
 * every day is empty and there is no scale to show. */
export function axisMax(values: number[]): number {
  const top = Math.max(0, ...values.filter(Number.isFinite));
  if (top <= 0) return 0;
  const raw = top / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  // The epsilon keeps 0.3 / 0.1 = 3.0000000000000004 from adding a step;
  // toPrecision drops float dust like 0.30000000000000004.
  return Number((Math.ceil(top / step - 1e-9) * step).toPrecision(12));
}

/** A bar's CSS height against the axis: a day with any use keeps a sliver so
 * it never reads as empty, an empty day is a 2px baseline tick. */
export function barHeight(value: number, max: number): string {
  if (!(max > 0) || !(value > 0)) return "2px";
  return `${Math.min(100, Math.max(3, (value / max) * 100))}%`;
}

/** "2026-09-21" → "09-21", the chart's own day label. */
export const shortDay = (day: string) => day.slice(5);

/** "2026-09-21" → "Sep 21", for a bar's accessible name. */
export function spokenDay(day: string, locale?: string): string {
  const d = new Date(`${day}T12:00:00`);
  return Number.isNaN(d.getTime()) ? day : d.toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/** A figure as the cost chart shows it. The dollars are estimates at
 * providers' list prices from the agent's own session records, so every one
 * of them says so: "est. $0.119". Token counts are counts. */
export const chartFigure = (text: string, estimate: boolean) => (estimate ? `est. ${text}` : text);

/** A bar's accessible name: "Sep 27: est. $0.119", or "Sep 27: 1.5k". */
export const barName = (day: string, text: string, estimate: boolean, locale?: string) =>
  `${spokenDay(day, locale)}: ${chartFigure(text, estimate)}`;
