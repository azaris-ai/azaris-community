import { queryOptions } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { PersistentLimits } from "@/lib/chat-effort";
import { queryKeys } from "@/lib/query-keys";
import { isFeatureEnabled } from "@/lib/features";
import { TIER_BLURB } from "@/lib/tiers";

// The chat model picker's data (GET /api/agents/{id}/provider/models): the models the agent's
// connection can run, with the catalog's names, price tags and badges.

export interface PickerModel {
  id: string;
  name: string;
  /** Rail group: openai, anthropic, google, xai, … and "azaris" for tiers. */
  vendor: string;
  /** "$" … "$$$+". */
  cost?: string;
  context_k?: number;
  vision: boolean;
  reasoning: boolean;
  new?: boolean;
  /** On the curated catalog: tested with Azaris agents. */
  recommended?: boolean;
  /** The connection this row runs on (the agent's own, or another it can
   * switch to), and where it bills. */
  provider?: string;
  source?: string;
  /** An Azaris AI tier row ("Standard", "Plus", …). */
  tier?: string;
  /** The model has a "max" effort: the Effort pickers offer Max on it. */
  max_effort?: boolean;
  /** A chat on this row can work on one message for hours: the chat's Effort
   * pill offers Persistent. Absent where the server has no such thing. */
  persistent?: boolean;
  /** Bring-your-own-key list prices, USD per million tokens. */
  input_per_m?: number;
  output_per_m?: number;
}

export interface PickerModels {
  provider: string;
  model: string;
  fast_mode: boolean;
  /** The agent's own effort, "" = the default (medium). */
  reasoning_effort?: string;
  configured: boolean;
  /** A hosted agent on its main agent's provider. */
  inherited: boolean;
  /** The list is what the account itself reported. */
  account_filtered: boolean;
  models: PickerModel[];
  /** Running row when the same model now has a preferred connection. */
  current?: PickerModel;
  limit_mode?: "credits" | "wait";
  /** Where one message on Persistent is stopped, when any row has it. */
  persistent_limits?: PersistentLimits;
  /** The pick is saved but the agent restarts to run it: queued since
   * `since`, running `running` (the picker's name for the old pick) until
   * then, when the server can tell. */
  applying?: { since: string; running?: string };
}

/** How often the list is read again while a pick waits on a restart, so the
 * pill stops saying "switching" once the agent runs it. */
export const APPLYING_POLL_MS = 10_000;

export const providerModelsOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.providerModels(agentId),
    queryFn: () =>
      api<PickerModels>(`/api/agents/${encodeURIComponent(agentId)}/provider/models`),
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data?.applying ? APPLYING_POLL_MS : false),
  });

/** What the picker says while a saved pick waits on the agent's restart, or "" when the agent runs the pick. */
export function applyingNote(data: Pick<PickerModels, "applying"> | undefined, name: string): string {
  if (!data?.applying) return "";
  const running = data.applying.running?.trim();
  return running && running !== name
    ? `Switching to ${name}. Your agent restarts to use it and runs ${running} until then.`
    : `Switching to ${name}. Your agent restarts to use it.`;
}

/** Saves the agent's model on the provider it runs (PUT /provider). A
 * hosted agent on its main agent's provider gets its own copy of that
 * connection with this model (the server snapshots it). */
export function saveAgentModel(agentId: string, data: PickerModels, model: PickerModel) {
  const provider = rowProvider(model, data);
  // The server resolves the preferred connection again at save time.
  // model_label is the picker's own name for what it landed on: the "Switched to X" divider's source of truth, not
  // this row's own `model.name` (an Azaris AI tier's row says "Standard",
  // the divider says "Azaris AI Standard").
  return api<{ provider: string; model: string; model_label?: string }>(`/api/agents/${encodeURIComponent(agentId)}/provider`, {
    method: "PUT",
    body: JSON.stringify({
      provider,
      model: model.id,
      // No key: the agent's own connection, or one it was connected to
      // before (the server takes it back from its stash).
      api_key: "",
      ...(provider === "openai-codex" && data.provider === "openai-codex" ? { fast_mode: data.fast_mode } : {}),
    }),
  });
}

/** The connection a row runs on. */
export function rowProvider(m: PickerModel, data: PickerModels): string {
  return m.provider || data.provider;
}

/** The footnote under the rows on screen when the agent's own connection
 * reported its list: it speaks only for that connection's rows. None when
 * none of them are showing (a vendor on AI credits), and worded for those
 * rows alone when credit rows sit beside them. */
export function accountNote(rows: PickerModel[], data: PickerModels): string | null {
  if (!data.account_filtered) return null;
  const own = rows.filter((m) => rowProvider(m, data) === data.provider);
  if (own.length === 0) return null;
  const what = data.provider === "openai-codex" ? "ChatGPT plan" : data.provider === "xai-oauth" ? "SuperGrok plan" : data.provider === "claude-subscription" ? "Claude plan" : data.provider === "google-ai-ultra" ? "Google AI Ultra plan" : "key";
  return own.length === rows.length
    ? `Showing the models your ${what} can run.`
    : `The models on your ${what} are the ones it can run.`;
}

/** Whether the rows span more than one connection (then each shows where it
 * bills). */
export function spansProviders(models: PickerModel[]): boolean {
  return new Set(models.map((m) => m.provider).filter(Boolean)).size > 1;
}

/** A row's identity: the same model can run on two connections. */
export function rowKey(m: PickerModel, data: PickerModels): string {
  return `${rowProvider(m, data)}:${m.id}`;
}

/** Rail order and names. Vendors with no model on the list are left out. */
export const VENDORS: readonly { id: string; name: string }[] = [
  { id: "azaris", name: "Azaris AI" },
  { id: "openai", name: "OpenAI" },
  { id: "anthropic", name: "Anthropic" },
  { id: "google", name: "Google" },
  { id: "xai", name: "xAI" },
  { id: "moonshot", name: "Moonshot" },
  { id: "zai", name: "Z.ai" },
  { id: "qwen", name: "Qwen" },
  { id: "deepseek", name: "DeepSeek" },
  { id: "minimax", name: "MiniMax" },
  { id: "mistral", name: "Mistral" },
  { id: "other", name: "Other" },
];

export type PickerView = "favorites" | "all" | string;

export interface PickerFilter {
  query: string;
  vision: boolean;
  reasoning: boolean;
  recommended?: boolean;
}

/** The rows a view shows: search spans every vendor; otherwise the rail
 * picks favorites, all, or one vendor. */
export function visibleModels(
  models: PickerModel[],
  view: PickerView,
  favorites: readonly string[],
  filter: PickerFilter,
): PickerModel[] {
  const q = filter.query.trim().toLowerCase();
  return models.filter((m) => {
    if (filter.vision && !m.vision && !m.tier) return false;
    if (filter.reasoning && !m.reasoning && !m.tier) return false;
    if (filter.recommended && !m.recommended && !m.tier) return false;
    if (q) {
      const vendor = VENDORS.find((v) => v.id === m.vendor)?.name ?? "";
      return `${m.name} ${m.id} ${vendor}`.toLowerCase().includes(q);
    }
    if (view === "favorites") return favorites.includes(m.id);
    if (view === "all") return true;
    return m.vendor === view;
  });
}

/** Connections that run only what the account's plan lists. */
const PLAN_PROVIDERS = new Set(["openai-codex", "claude-subscription", "xai-oauth", "google-ai-ultra", "managed"]);

const MODEL_ID = /^[a-zA-Z0-9._:/-]{1,128}$/;

/** An id no list knows, offered as typed on each connection billed by key. */
export function typedModels(models: PickerModel[], query: string): PickerModel[] {
  const id = query.trim();
  if (!isFeatureEnabled("typedModelIds") || !MODEL_ID.test(id)) return [];
  if (id.includes("..") || id.includes("//") || id.startsWith("/") || id.endsWith("/")) return [];
  const keys = new Map<string, string | undefined>();
  for (const m of models) if (m.provider && !PLAN_PROVIDERS.has(m.provider)) keys.set(m.provider, m.source);
  return [...keys].map(([provider, source]) => ({ id, name: id, vendor: "other", provider, source, vision: false, reasoning: false }));
}

/** The rail: favorites, all, then each vendor that has a model. */
export function railVendors(models: PickerModel[]): { id: string; name: string }[] {
  return VENDORS.filter((v) => models.some((m) => m.vendor === v.id));
}

/** The second line of a row. */
export function modelDetail(m: PickerModel, provider: string, tagged = false): string {
  if (m.tier) return TIER_BLURB[m.tier] ?? "";
  const parts: string[] = [];
  if (m.input_per_m != null && m.output_per_m != null && provider !== "managed") {
    parts.push(`${usd(m.input_per_m)} in · ${usd(m.output_per_m)} out per 1M tokens`);
  } else if (m.source && !tagged) {
    // Where it bills, as the server says it per row ("Included with your
    // ChatGPT plan" only for a model the plan lists, "Uses AI credits" on
    // Azaris AI).
    parts.push(m.source);
  }
  if (m.context_k) parts.push(`${contextLabel(m.context_k)} context`);
  return parts.join(" · ");
}

function usd(n: number): string {
  return n < 1 ? `$${n.toFixed(2)}` : `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
}

function contextLabel(k: number): string {
  return k >= 1000 ? `${Math.round(k / 100) / 10}M` : `${k}K`;
}

// Favorites live on the account (GET|PUT /api/prefs/model-favorites, so
// they follow the owner across browsers). The browser copy is the fallback
// while the API can't store them (503 before its migration), and the
// browser's favorites move up from it the first time (mergeFavorites).
const FAVORITES_KEY = "azaris.modelPicker.favorites";
const FAVORITES_MOVED_KEY = "azaris.modelPicker.favoritesMoved";

/** Whether this browser's own favorites went up to the account already.
 * After that the account's list is the list: one taken off elsewhere must
 * not come back from here. */
export function favoritesMoved(): boolean {
  try {
    return window.localStorage.getItem(FAVORITES_MOVED_KEY) === "yes";
  } catch {
    return false;
  }
}

export function markFavoritesMoved(): void {
  try {
    window.localStorage.setItem(FAVORITES_MOVED_KEY, "yes");
  } catch {
    // Storage may be unavailable in this browser.
  }
}

/** The account's favorites, or null when the API can't say. */
export async function loadAccountFavorites(): Promise<string[] | null> {
  try {
    const body = await api<{ models?: unknown }>("/api/prefs/model-favorites");
    return Array.isArray(body.models) ? body.models.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return null;
  }
}

/** Saves the account's favorites; false when it couldn't. */
export async function saveAccountFavorites(models: string[]): Promise<boolean> {
  try {
    await api("/api/prefs/model-favorites", { method: "PUT", body: JSON.stringify({ models }) });
    return true;
  } catch {
    return false;
  }
}

/** The account's list, plus any the browser held that it lacks (once). */
export function mergeFavorites(account: readonly string[], browser: readonly string[]): string[] {
  return [...account, ...browser.filter((id) => !account.includes(id))];
}

export function readFavorites(): string[] {
  try {
    const raw = window.localStorage.getItem(FAVORITES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function writeFavorites(list: string[]): void {
  try {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch {
    // Private mode or blocked storage: favorites just don't stick.
  }
}

export function toggleFavorite(list: readonly string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Whether the list mixes recommended models with others (the Recommended
 * filter chip only means something then; the badge always shows). */
export function mixesRecommended(models: PickerModel[]): boolean {
  return models.some((m) => m.recommended) && models.some((m) => !m.recommended && !m.tier);
}

/** Explain only billing options present on this agent. */
export function billingNote(data: PickerModels): string {
  const sources = new Set(data.models.map((m) => rowProvider(m, data)));
  const plan = ["openai-codex", "claude-subscription", "xai-oauth", "google-ai-ultra"].some((p) => sources.has(p));
  const key = ["openai", "anthropic", "openrouter", "xai", "gemini"].some((p) => sources.has(p));
  const credits = sources.has("managed");
  const note = plan && key && credits
    ? "If your plan doesn’t cover a model, your API key takes priority over credits."
    : plan && credits
      ? "Models use your plan when available."
      : key && credits
        ? "Models use your API key before AI credits."
        : "";
  if (!plan || !data.limit_mode) return note;
  const limit = data.limit_mode === "wait"
    ? "At your plan limit, your agent waits for a reset."
    : "When your plan runs out, your agent uses available AI credits until it resets.";
  return [note, limit].filter(Boolean).join(" ");
}
