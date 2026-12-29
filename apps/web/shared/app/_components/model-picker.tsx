"use client";

import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BadgeCheck, Brain, Check, ChevronDown, ChevronUp, Eye, Filter, LayoutGrid, Loader2, Lock, Search, Star } from "lucide-react";

import { VendorMark } from "@/app/_components/vendor-mark";
import { Menu } from "@/app/_components/ui/menu";
import { useToast } from "@/app/_components/toast";
import { useOptionalAppContext } from "@/app/_hooks/app-context";
import type { ChatSessionSummary, MePlan } from "@/lib/types";
import { ApiError } from "@/lib/api";
import {
  chatModelPill,
  chatModelRows,
  effectiveChatModel,
  pendingChatModel,
  saveChatModel,
  setPendingChatModel,
  subscribePendingChatModel,
} from "@/lib/chat-model";
import { sessionsOptions } from "@/lib/queries/sessions";
import {
  applyingNote,
  mixesRecommended,
  accountNote,
  billingNote,
  modelDetail,
  providerModelsOptions,
  railVendors,
  loadAccountFavorites,
  mergeFavorites,
  readFavorites,
  saveAccountFavorites,
  rowKey,
  rowProvider,
  saveAgentModel,
  spansProviders,
  favoritesMoved,
  markFavoritesMoved,
  toggleFavorite,
  typedModels,
  visibleModels,
  writeFavorites,
  VENDORS,
  type PickerFilter,
  type PickerModel,
  type PickerModels,
  type PickerView,
} from "@/lib/model-picker";
import { queryKeys } from "@/lib/query-keys";
import { restartsOnce, tierLock, tierLockLabel } from "@/lib/tiers";
import { cn } from "@/lib/utils";

// The chat model picker: a rail of vendors on the left,
// the models on the right with their price tag, badges and what they can
// take, a search over all of them, and a star to keep favorites on top.
// It lists only what the agent's connection can run (the API filters by the
// ChatGPT plan, the key's own model list, or the curated OpenRouter list),
// and picking one saves the agent's model: the same save as Settings, which
// lands in place where it can and restarts where it can't.
//
// Two triggers: "composer" is the pill under the chat box, "field" is the
// Settings provider card's input-looking select. Given onChange, the picker
// only selects (Settings saves with its own button, fast mode and all).
//
// "This chat only": given the open conversation, the composer's panel
// offers a second scope. "Agent default" is the save above (routines
// included); "This chat only" runs just this conversation on a model of the
// agent's current connection, and the pill says so ("Astra · this chat")
// until "Use the agent's model" clears it.

type PickerScope = "agent" | "chat";

export function ModelPicker({
  agentId,
  variant = "composer",
  disabled,
  value,
  onChange,
  onSwitched,
  onSaved,
  sessionKey,
}: {
  agentId: string;
  variant?: "composer" | "field";
  disabled?: boolean;
  /** Controlled: the selected id, and the picker saves nothing itself. */
  value?: string;
  onChange?: (model: string) => void;
  /** A self-managed save just landed on a different connection or model:
   * the open chat can show the "Switched to X" divider instantly, before
   * its own next transcript fetch would otherwise pick it up. */
  onSwitched?: (label: string) => void;
  /** Every self-managed save that succeeded, with what the server saved:
   * Settings re-reads its provider record (the row's billing line and the
   * connections follow the pick). */
  onSaved?: (saved: { provider: string; model: string }) => void;
  /** The open conversation: the composer then offers "This chat only". */
  sessionKey?: string;
}) {
  const query = useQuery({ ...providerModelsOptions(agentId), enabled: !!agentId });
  const chatScoped = variant === "composer" && !value && !onChange && !!sessionKey;
  // The conversation's stored pick rides the agent's list (shared cache).
  const sessions = useQuery({ ...sessionsOptions(agentId), enabled: !!agentId && chatScoped });
  const waiting = useSyncExternalStore(
    subscribePendingChatModel,
    () => (chatScoped && sessionKey ? pendingChatModel(agentId, sessionKey) : undefined),
    () => undefined,
  );
  const [scope, setScope] = useState<PickerScope>("agent");
  const qc = useQueryClient();
  const toast = useToast();
  // A free trial and the Starter plan run Standard only: other tiers show a
  // lock and say why, instead of a save the server refuses.
  const plan = useOptionalAppContext()?.me?.plan;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [placement, setPlacement] = useState<{ side: "top" | "bottom"; listMax: number }>({ side: "top", listMax: 512 });

  const raw = query.data;
  // Settings picks within the connection it shows (its tiles switch
  // provider); the composer offers every connection the agent can use.
  // A list without models (an error body, an older server) reads as empty:
  // the composer hides the picker rather than break the chat box.
  const data = useMemo(() => {
    if (!raw) return raw;
    const models = Array.isArray(raw.models) ? raw.models : [];
    return { ...raw, models: onChange ? models.filter((m) => !m.provider || m.provider === raw.provider) : models };
  }, [raw, onChange]);
  const selectedId = value ?? data?.model;
  const current = data?.models.find((m) => m.id === selectedId && (!m.provider || m.provider === data.provider))
    ?? (data?.current?.id === selectedId && data?.current?.provider === data?.provider ? data?.current : undefined);
  const listed = chatScoped ? sessions.data?.find((s) => s.session_key === sessionKey) : undefined;
  const chatModel = chatScoped && data ? effectiveChatModel(data, listed, waiting) : "";
  const chatRow = chatModel && data ? chatModelRows(data).find((m) => m.id === chatModel) : undefined;
  const chatData = useMemo(() => (data ? { ...data, models: chatModelRows(data) } : data), [data]);
  // A saved pick the agent restarts to run (provider changes): the trigger
  // spins and says so until it does.
  const switching = applyingNote(data, current?.name ?? selectedId ?? "the new model");

  // Composer: nothing to pick until a provider is connected.
  if (variant === "composer" && (!data || !data.configured || data.models.length === 0)) return null;

  async function pick(model: PickerModel) {
    if (!data || saving) return;
    setOpen(false);
    const lock = tierLock(model, plan);
    if (lock) {
      toast({ title: `${model.name} isn't on your plan yet`, description: lock, duration: 8000 });
      return;
    }
    if (chatScoped && scope === "chat") {
      await pickForChat(model);
      return;
    }
    if (onChange) {
      onChange(model.id);
      return;
    }
    const asked = rowProvider(model, data);
    if (model.id === data.model && asked === data.provider) return;
    setSaving(model.id);
    try {
      const saved = await saveAgentModel(agentId, data, model);
      const provider = saved?.provider || asked;
      const switchesProvider = provider !== data.provider;
      qc.setQueryData<PickerModels>(queryKeys.providerModels(agentId), (prev) =>
        prev ? { ...prev, provider, model: saved?.model || model.id, inherited: false } : prev,
      );
      void qc.invalidateQueries({ queryKey: queryKeys.providerModels(agentId) });
      // A pick that can't switch in place queues its restart only after the
      // try: read again so the pill catches it (and then polls until done).
      if (switchesProvider) {
        window.setTimeout(() => void qc.invalidateQueries({ queryKey: queryKeys.providerModels(agentId) }), 20_000);
      }
      if (saved?.model_label) onSwitched?.(saved.model_label);
      onSaved?.({ provider, model: saved?.model || model.id });
      toast(
        switchesProvider
          ? {
              title: `Switched to ${model.name}`,
              description: `${landedOn(provider, model)} — your agent uses it from the next message, or ${restartsOnce} if it can't switch in place.`,
              duration: 8000,
            }
          : { title: `Switched to ${model.name}`, description: "Your agent uses it from the next message.", duration: 4000 },
      );
    } catch (err) {
      toast({ title: "Couldn't switch model", description: err instanceof ApiError || err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(null);
    }
  }

  // "This chat only": the conversation's own model, or null for the agent's.
  // A conversation the server doesn't list yet (no message in it) keeps the
  // pick for its first message (lib/chat-model.ts).
  async function pickForChat(model: PickerModel | null) {
    if (!data || !sessionKey || saving) return;
    setOpen(false);
    const id = model?.id ?? "";
    if (id === chatModel) return;
    const done = () =>
      toast(
        model
          ? { title: `This chat uses ${model.name}`, description: `From the next message. Your agent and its routines stay on ${current?.name ?? "their model"}.`, duration: 6000 }
          : { title: "This chat uses the agent's model again", description: "From the next message.", duration: 4000 },
      );
    if (!listed) {
      setPendingChatModel(agentId, sessionKey, id || undefined);
      done();
      return;
    }
    setSaving(id || "agent-default");
    try {
      const saved = await saveChatModel(agentId, sessionKey, id);
      setPendingChatModel(agentId, sessionKey, undefined);
      qc.setQueryData<ChatSessionSummary[]>(queryKeys.sessions(agentId), (prev) =>
        prev?.map((s) =>
          s.session_key === sessionKey
            ? { ...s, chat_model: saved?.chat_model || undefined, chat_model_provider: saved?.chat_model_provider || undefined }
            : s,
        ),
      );
      done();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Listed, but gone from the server: the first message carries it.
        setPendingChatModel(agentId, sessionKey, id || undefined);
        done();
        return;
      }
      toast({ title: "Couldn't change this chat's model", description: err instanceof ApiError || err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(null);
    }
  }

  // The pill names the chat's own model while it has one.
  const pillRow = chatModel ? chatRow : current;
  const label = chatModel ? chatModelPill(chatRow?.name ?? chatModel) : (current?.name || selectedId || (variant === "field" ? "Choose a model" : "Model"));
  // Settings saves the same record without this cache: read it again on open.
  // Open toward the roomier side of the trigger and fit the list to it: a
  // Settings field halfway down the page opened downward past the fold,
  // where the page can't scroll (a scroll closes the menu).
  const toggle = () => {
    if (!open) {
      void query.refetch();
      // Opens on the scope in force: a chat with its own model on "This chat only".
      setScope(chatModel ? "chat" : "agent");
      const r = triggerRef.current?.getBoundingClientRect();
      if (r) {
        const above = r.top - 16;
        const below = window.innerHeight - r.bottom - 16;
        const side = variant === "composer" || above > below ? "top" : "bottom";
        // Less the search bar (and the filter row, when it opens).
        setPlacement({ side, listMax: Math.max(160, (side === "top" ? above : below) - 100) });
      }
    }
    setOpen((v) => !v);
  };

  return (
    <>
      {variant === "composer" ? (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled || !!saving}
          onClick={toggle}
          title={
            chatModel
              ? `This chat's model. Your agent's is ${current?.name ?? "unchanged"}.`
              : switching || pillRow?.source || "Choose model"
          }
          data-shortcut="model"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`Choose model · ${!chatModel && switching ? "Switching models…" : label}`}
          data-chat-model={chatModel || undefined}
          data-switching={(!chatModel && !!switching) || undefined}
          className={cn(
            "ml-1.5 flex h-8 min-w-0 max-w-52 items-center gap-1.5 rounded-full px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground disabled:opacity-50",
            chatModel && "max-w-64 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary",
          )}
        >
          {saving || (!chatModel && switching) ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin" />
          ) : (
            <VendorMark vendor={pillRow?.vendor ?? "other"} small />
          )}
          <span className="truncate">{!chatModel && switching ? "Switching models…" : label}</span>
          {pillRow?.cost && <CostTag cost={pillRow.cost} />}
          {open ? <ChevronUp className="size-3.5 shrink-0" /> : <ChevronDown className="size-3.5 shrink-0" />}
        </button>
      ) : (
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled || !!saving || !data}
          onClick={toggle}
          title={switching || undefined}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={selectedId ? `Choose model · ${label}` : label}
          className="flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition-colors hover:border-primary/40 focus-visible:border-primary/60 disabled:pointer-events-none disabled:opacity-40"
        >
          <span className="flex min-w-0 items-center gap-2">
            {saving || query.isLoading || switching ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
            ) : (
              <VendorMark vendor={current?.vendor ?? "other"} small />
            )}
            <span className="truncate text-left">{label}</span>
            {current?.cost && <CostTag cost={current.cost} />}
          </span>
          <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
      )}
      <Menu
        open={open && !!data}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        side={placement.side}
        role="dialog"
        aria-label="Choose model"
        className={cn(
          "overflow-hidden p-0",
          (data?.models.length ?? 0) > 8 ? "w-[min(36rem,calc(100vw-1rem))]" : "w-[min(30rem,calc(100vw-1rem))]",
        )}
      >
        {data && chatData && (
          <PickerPanel
            data={chatScoped && scope === "chat" ? chatData : data}
            selectedId={chatScoped && scope === "chat" ? chatModel : (selectedId ?? "")}
            listMax={placement.listMax}
            plan={plan}
            onPick={pick}
            notice={switching}
            scopeBar={
              chatScoped ? (
                <ScopeBar
                  scope={scope}
                  onScope={setScope}
                  chatModelName={chatModel ? (chatRow?.name ?? chatModel) : ""}
                  agentModelName={current?.name ?? data.model}
                  onUseAgentModel={() => void pickForChat(null)}
                />
              ) : undefined
            }
          />
        )}
      </Menu>
    </>
  );
}

/** "Agent default" or "This chat only", over the composer panel's search,
 * with what each one means and, while the chat has its own model, the way
 * back to the agent's. */
function ScopeBar({
  scope,
  onScope,
  chatModelName,
  agentModelName,
  onUseAgentModel,
}: {
  scope: PickerScope;
  onScope: (scope: PickerScope) => void;
  /** The chat's own model, or "" when it follows the agent. */
  chatModelName: string;
  agentModelName: string;
  onUseAgentModel: () => void;
}) {
  return (
    <div className="border-b border-border px-3 py-2">
      <div role="radiogroup" aria-label="Applies to" className="flex gap-1 rounded-lg bg-muted/50 p-0.5">
        {(
          [
            ["agent", "Agent default"],
            ["chat", "This chat only"],
          ] as const
        ).map(([id, name]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={scope === id}
            onClick={() => onScope(id)}
            className={cn(
              "flex-1 rounded-md px-2 py-1 text-[12.5px] font-medium transition-colors",
              scope === id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[11.5px] leading-snug text-muted-foreground">
        {scope === "agent"
          ? chatModelName
            ? `Changes your agent's model and its routines. This chat stays on ${chatModelName}.`
            : "Changes your agent's model, for every chat and its routines."
          : `Only this chat changes. Your agent and its routines stay on ${agentModelName}.`}
      </p>
      {scope === "chat" && chatModelName && (
        <button
          type="button"
          onClick={onUseAgentModel}
          className="mt-1.5 w-full rounded-md border border-border px-2 py-1.5 text-left text-[12.5px] text-foreground transition-colors hover:bg-muted/60"
        >
          Use the agent's model ({agentModelName})
        </button>
      )}
    </div>
  );
}

function PickerPanel({
  data,
  selectedId,
  listMax,
  plan,
  onPick,
  notice,
  scopeBar,
}: {
  data: PickerModels;
  selectedId: string;
  /** The most the list may take, in px: the room on the side it opened. */
  listMax: number;
  /** The owner's plan, for the tiers it locks. */
  plan?: MePlan;
  onPick: (m: PickerModel) => void;
  /** A line over everything: the saved pick waits on a restart. */
  notice?: string;
  /** The composer's "Agent default" / "This chat only" switch, on top. */
  scopeBar?: React.ReactNode;
}) {
  const [favorites, setFavorites] = useState<string[]>([]);
  const [filter, setFilter] = useState<PickerFilter>({ query: "", vision: false, reasoning: false });
  const [showFilters, setShowFilters] = useState(false);
  const [view, setView] = useState<PickerView>("all");
  const [active, setActive] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const favs = readFavorites();
    setFavorites(favs);
    // The account's list wins; the browser's move up to it once.
    let cancelled = false;
    void loadAccountFavorites().then((account) => {
      if (cancelled || account === null) return;
      const merged = favoritesMoved() ? account : mergeFavorites(account, favs);
      setFavorites(merged);
      if (merged.length !== account.length) void saveAccountFavorites(merged);
      markFavoritesMoved();
      writeFavorites(merged);
      if (!data.models.some((m) => favs.includes(m.id)) && data.models.some((m) => merged.includes(m.id))) {
        setView("favorites");
      }
    });
    // Open on favorites when any of them is on this list.
    if (data.models.some((m) => favs.includes(m.id))) setView("favorites");
    // A phone's keyboard would cover the list (and its resize closes the
    // menu). Next frame: the surface is hidden until it has measured where
    // it goes, and a hidden input takes no focus.
    const frame = window.matchMedia?.("(pointer: coarse)").matches
      ? 0
      : requestAnimationFrame(() => searchRef.current?.focus());
    return () => {
      cancelled = true;
      if (frame) cancelAnimationFrame(frame);
    };
  }, [data.models]);

  const rail = useMemo(() => railVendors(data.models), [data.models]);
  const mixed = useMemo(() => mixesRecommended(data.models), [data.models]);
  const billing = useMemo(() => billingNote(data), [data]);
  const multi = useMemo(() => spansProviders(data.models), [data.models]);
  const known = useMemo(() => visibleModels(data.models, view, favorites, filter), [data.models, view, favorites, filter]);
  // A model no list knows can still be run by its id, where that is allowed.
  const typed = known.length === 0 && !!filter.query.trim();
  const rows = useMemo(() => (typed ? typedModels(data.models, filter.query) : known), [typed, known, data.models, filter.query]);
  useEffect(() => setActive(0), [view, filter]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const star = (id: string) => {
    const next = toggleFavorite(favorites, id);
    setFavorites(next);
    writeFavorites(next);
    void saveAccountFavorites(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, rows.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && rows[active]) {
      e.preventDefault();
      onPick(rows[active]);
    }
  };

  // All models and search results read in vendor sections.
  const grouped = !typed && (view === "all" || !!filter.query.trim());
  const heading = typed && rows.length > 0
    ? "Use this model ID"
    : filter.query
    ? `Results for “${filter.query.trim()}”`
    : view === "favorites"
      ? "Favorites"
      : view === "all"
        ? "All models"
        : (rail.find((v) => v.id === view)?.name ?? "");

  return (
    <div className="flex flex-col">
      {notice && (
        <p role="status" className="flex items-start gap-1.5 border-b border-border bg-amber-500/10 px-3 py-2 text-[12px] leading-snug text-amber-500">
          <Loader2 className="mt-0.5 size-3 shrink-0 animate-spin" />
          <span>{notice}</span>
        </p>
      )}
      {scopeBar}
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={searchRef}
          value={filter.query}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          onKeyDown={onKeyDown}
          placeholder="Search models…"
          aria-label="Search models"
          className="h-8 min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none placeholder:text-muted-foreground/60 md:text-sm"
        />
        <button
          type="button"
          onClick={() => setShowFilters((v) => !v)}
          title="Filter"
          className={cn(
            "rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
            (showFilters || filter.vision || filter.reasoning || filter.recommended) && "text-foreground",
          )}
        >
          <Filter className="size-4" />
        </button>
      </div>
      {billing && (
        <p className="border-b border-border bg-muted/30 px-3 py-2 text-xs leading-snug text-muted-foreground">
          {billing}
        </p>
      )}
      {showFilters && (
        <div className="flex gap-1.5 border-b border-border px-3 py-2">
          <FilterChip on={filter.vision} onClick={() => setFilter((f) => ({ ...f, vision: !f.vision }))}>
            <Eye className="size-3.5" /> Sees images
          </FilterChip>
          <FilterChip on={filter.reasoning} onClick={() => setFilter((f) => ({ ...f, reasoning: !f.reasoning }))}>
            <Brain className="size-3.5" /> Reasoning
          </FilterChip>
          {mixed && (
            <FilterChip on={!!filter.recommended} onClick={() => setFilter((f) => ({ ...f, recommended: !f.recommended }))}>
              <BadgeCheck className="size-3.5" /> Recommended
            </FilterChip>
          )}
        </div>
      )}
      <div className="flex" style={{ height: Math.min(data.models.length > 8 ? 512 : 416, Math.max(120, listMax - (billing ? 68 : 0))) }}>
        {/* The rail scrolls when it must, but never shows a scrollbar: a
            macOS "always show scroll bars" setting drew two in a 56 px column. */}
        <div className="flex w-14 shrink-0 flex-col items-center gap-0.5 overflow-y-auto overflow-x-hidden border-r border-border py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <RailButton label="Favorites" on={view === "favorites" && !filter.query} onClick={() => setView("favorites")}>
            <Star className="size-4" />
          </RailButton>
          <RailButton label="All models" on={view === "all" && !filter.query} onClick={() => setView("all")}>
            <LayoutGrid className="size-4" />
          </RailButton>
          <div className="my-1.5 h-px w-6 shrink-0 bg-border" />
          {rail.map((v) => (
            <RailButton key={v.id} label={v.name} on={view === v.id && !filter.query} onClick={() => setView(v.id)}>
              <VendorMark vendor={v.id} />
            </RailButton>
          ))}
        </div>
        <div ref={listRef} className="min-w-0 flex-1 overflow-y-auto p-1.5">
          {!grouped && (!typed || rows.length > 0) && <SectionLabel>{heading}</SectionLabel>}
          {rows.length === 0 ? (
            <p className="px-2 py-6 text-center text-[13px] text-muted-foreground">
              {view === "favorites" && !filter.query ? "Star a model to keep it here." : "No models match."}
            </p>
          ) : (
            rows.map((m, i) => (
              <Fragment key={rowKey(m, data)}>
              {grouped && (i === 0 || rows[i - 1].vendor !== m.vendor) && (
                <SectionLabel>{VENDORS.find((v) => v.id === m.vendor)?.name ?? m.vendor}</SectionLabel>
              )}
              <ModelRow
                index={i}
                model={m}
                provider={rowProvider(m, data)}
                selected={m.id === selectedId && rowProvider(m, data) === data.provider}
                tag={multi ? m.source : undefined}
                locked={tierLock(m, plan)}
                lockLabel={tierLockLabel(plan)}
                active={i === active}
                favorite={favorites.includes(m.id)}
                badge={!!m.recommended && !m.tier}
                onHover={() => setActive(i)}
                onPick={() => onPick(m)}
                onStar={() => star(m.id)}
              />
              </Fragment>
            ))
          )}
          {(() => {
            const note = typed ? null : accountNote(rows, data);
            return note ? <p className="px-2 pb-1 pt-2 text-[11px] text-muted-foreground/70">{note}</p> : null;
          })()}
        </div>
      </div>
    </div>
  );
}

function ModelRow({
  index,
  model,
  provider,
  selected,
  active,
  favorite,
  badge,
  tag,
  locked,
  lockLabel,
  onHover,
  onPick,
  onStar,
}: {
  index: number;
  model: PickerModel;
  provider: string;
  selected: boolean;
  active: boolean;
  favorite: boolean;
  /** Recommended: tested with Azaris agents. */
  badge: boolean;
  /** Where the row bills, when the list spans connections. */
  tag?: string;
  /** Why the plan doesn't allow it (a tier on a trial or Starter), or null:
   * the lock's tooltip and the message a tap shows. */
  locked?: string | null;
  /** The locked row's short line. */
  lockLabel?: string;
  onHover: () => void;
  onPick: () => void;
  onStar: () => void;
}) {
  const detail = locked ? (lockLabel ?? locked) : modelDetail(model, provider, !!tag);
  return (
    <div
      data-row={index}
      role="option"
      aria-label={model.name}
      aria-selected={selected}
      aria-disabled={locked ? true : undefined}
      onMouseEnter={onHover}
      onClick={onPick}
      className={cn(
        "group flex cursor-pointer items-start gap-2 rounded-lg px-2 py-2 transition-colors",
        active && "bg-muted/60",
        locked && "opacity-60",
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn("truncate text-[14px] font-medium", selected ? "text-foreground" : "text-foreground/85")}>
            {model.name}
          </span>
          {badge && (
            <span title="Recommended — tested with Azaris agents" className="shrink-0 text-primary">
              <BadgeCheck className="size-4" />
            </span>
          )}
          {model.cost && <CostTag cost={model.cost} />}
          {locked && (
            <span title={locked} className="shrink-0 text-muted-foreground">
              <Lock className="size-3.5" />
            </span>
          )}
          {model.new && (
            <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-amber-500">
              New
            </span>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStar();
            }}
            title={favorite ? "Remove from favorites" : "Add to favorites"}
            aria-label={`${favorite ? "Remove from favorites" : "Add to favorites"}: ${model.name}`}
            className={cn(
              "shrink-0 rounded p-0.5 transition-opacity",
              favorite ? "text-amber-500" : "text-muted-foreground/50 opacity-0 hover:text-foreground group-hover:opacity-100",
            )}
          >
            <Star className="size-3.5" fill={favorite ? "currentColor" : "none"} />
          </button>
        </div>
        {(detail || tag) && (
          <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
            {tag && (
              <span
                className={cn(
                  "shrink-0 rounded-full px-1.5 py-px text-[10.5px] font-medium",
                  provider === "managed" ? "bg-primary/10 text-primary" : "bg-emerald-500/10 text-emerald-500",
                )}
              >
                {tag}
              </span>
            )}
            {detail && <span className="truncate">{detail}</span>}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-0.5">
        {model.vision && (
          <span title="Sees images" className="rounded-md bg-emerald-500/10 p-1 text-emerald-500">
            <Eye className="size-3.5" />
          </span>
        )}
        {model.reasoning && (
          <span title="Reasoning" className="rounded-md bg-violet-500/10 p-1 text-violet-400">
            <Brain className="size-3.5" />
          </span>
        )}
        <span className="flex w-5 justify-center">{selected && <Check className="size-4 text-primary" />}</span>
      </div>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70 first:pt-0.5">
      {children}
    </div>
  );
}

function CostTag({ cost }: { cost: string }) {
  const expensive = cost.startsWith("$$$");
  return (
    <span className={cn("shrink-0 text-[11px] font-semibold tabular-nums", expensive ? "text-rose-400/90" : "text-emerald-500/90")}>
      {cost}
    </span>
  );
}

function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[12px] transition-colors",
        on ? "border-primary/50 bg-primary/10 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

function RailButton({ label, on, onClick, children }: { label: string; on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground",
        on && "bg-muted text-foreground ring-1 ring-border",
      )}
    >
      {children}
    </button>
  );
}

/** Where a pick that changed connection now bills, by the connection the
 * server saved it on, even if the available connections changed. */
function landedOn(provider: string, model: PickerModel): string {
  if (provider === "managed") return "Uses AI credits";
  if (provider === "openai-codex") return "Your ChatGPT plan";
  if (provider === "xai-oauth") return "Your SuperGrok plan";
  if (provider === "claude-subscription") return "Your Claude plan";
  if (provider === "google-ai-ultra") return "Your Google AI Ultra plan";
  if (provider === "openai") return "Your OpenAI key";
  if (provider === "anthropic") return "Your Claude key";
  if (provider === "openrouter") return "Your OpenRouter key";
  if (provider === "xai") return "Your xAI key";
  if (provider === "gemini") return "Your Gemini key";
  return model.provider === provider && model.source ? model.source : "A new connection";
}
