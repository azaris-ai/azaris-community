// What is left of a plan's limits, in the words the Usage page and the chat
// use for it.

/** `reset` is an ISO time, or missing when the plan doesn't say. `model` is
 * the only one it limits, `minutes` how long it lasts from one reset to the
 * next. */
export interface PlanWindow {
  label: string;
  used: number;
  reset?: string;
  model?: string;
  minutes?: number;
}

export interface PlanReading {
  windows: PlanWindow[];
  /** Resets the account has saved up. */
  banked: number;
  /** When it was read, in milliseconds. */
  checked: number;
  /** An older reading: the plan can't be asked right now. */
  stale?: boolean;
}

export interface UsagePlan {
  provider: string;
  /** For one that `planNames` doesn't have. */
  name?: string;
  /** What the owner pays for: "Plus", "Max". */
  plan?: string;
  /** Its sign-in no longer works. */
  expired?: boolean;
  /** It never says how much is left. */
  unknown?: boolean;
  /** Where the company shows it instead. */
  manage?: string;
  /** It would say so here, after a sign-in of its own. */
  offer?: boolean;
  /** Being read now. */
  reading?: boolean;
  /** What else it says, below its limits. */
  note?: string;
  usage: PlanReading;
}

/** What each agent used of one plan. */
export interface PlanAgents {
  provider: string;
  /** The one that used most first. */
  agents: {
    id: string;
    name: string;
    tokens: number;
    chats: number;
    /** Of what all of them used, from 0 to 1. */
    share: number;
  }[];
}

/** Every agent that used one of the plans, over a number of days. */
export interface AgentUsage {
  days: number;
  /** How many agents there are, whether they used a plan or not. */
  agents: number;
  plans: PlanAgents[];
  /** The names of the agents that could not be counted. */
  missing: string[];
}

/** "62%". Never 0% or 100% for a share that isn't. */
export const shareOf = (share: number) => (share > 0 && share < 0.01 ? "<1%" : share < 1 && share > 0.99 ? ">99%" : `${Math.round(share * 100)}%`);

export const planNames: Record<string, string> = {
  chatgpt: "ChatGPT",
  "claude-plan": "Claude",
  "google-ai-ultra": "Gemini",
  supergrok: "Grok",
};

/** How much is left, in percent. */
export const left = (w: PlanWindow) => Math.round(100 - Math.max(0, Math.min(100, w.used)));

export const limitName = (w: PlanWindow) => (w.label === "Session" ? "5-hour" : w.label) + (w.model ? ` · ${w.model}` : "");

/** The limit a chat on this model runs into first. */
export function tightest(account: UsagePlan | undefined, model: string): PlanWindow | undefined {
  const windows = account?.expired
    ? []
    : (account?.usage.windows.filter((w) => !w.model || model.toLowerCase().includes(w.model.toLowerCase())) ?? []);
  return [...windows].sort((a, b) => b.used - a.used)[0];
}

/** How much of the window's time is still to come, from 0 to 1. */
export function timeLeft(w: PlanWindow, now: number): number | undefined {
  const until = Date.parse(w.reset ?? "") - now;
  return Number.isNaN(until) || !w.minutes ? undefined : Math.max(0, Math.min(1, until / (w.minutes * 60_000)));
}

export function resetIn(iso?: string, now = Date.now()): string {
  const minutes = Math.round((Date.parse(iso ?? "") - now) / 60_000);
  if (Number.isNaN(minutes)) return "";
  if (minutes <= 0) return "resetting…";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return `resets in ${days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`}`;
}

/** "2d 22h", "4d" or "35m", for a narrow column. */
export const shortReset = (w: PlanWindow, now: number) =>
  resetIn(w.reset, now).replace("resets in ", "").replace("resetting…", "now").replace(/ 0[hm]$/, "");

/** How long ago a reading was taken: "just now", "14 min ago". */
export function readingAge(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
