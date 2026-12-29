"use client";

import { type ReactNode, useState } from "react";
import { ArrowRight, Blocks, CheckCircle2, Loader2, Search, X } from "lucide-react";
import { ProviderIcon } from "@azaris/ui/provider-icon";

import { AgentAvatar } from "@/app/_components/shell2/agent-avatar";
import { Button } from "@/app/_components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/app/_components/ui/dialog";
import { accessLine, allowedAgents, type IntegrationAccess, sharedRecordsForTile } from "@/lib/integration-access";
import { matchesQuery, showsTileSearch, type TileKinds } from "@/lib/tile-search";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";

import { LogoLetter } from "./card-parts";
import type { ChannelRecord } from "./channel-card";

// The screen behind Integrations and Ways to talk: a grid of apps with their
// search, and the card each one opens. What the apps are, whether they are
// connected and what their cards do comes from the product that shows it.

/** The group the messaging apps are in. */
export const CHANNELS = "Channels";

/** The line under "Integrations", on the page and in its window. */
export const INTEGRATIONS_BLURB =
  "Gmail, your calendar and the other apps your agents work with. Connect one once, then choose which agents can use it.";

export interface TileAccess {
  agents: Agent[];
  line: string;
}

export interface AppTile {
  id: string;
  name: string;
  /** Hidden words the search finds it by. */
  keywords: string;
  category: string;
  icon?: string;
  /** What opens when it is clicked. */
  card: ReactNode;
  connected: boolean;
  /** Shown only when searched for, connected or browsing everything. */
  extra?: boolean;
  /** Its card has no header of its own. */
  untitled?: boolean;
  /** Under the name, in place of the category. */
  line?: string;
  /** Not on the owner's plan: greyed, and its card says how to get it. */
  locked?: boolean;
  /** Connected, and not working. */
  problem?: boolean;
  /** Who can use it, when some agents can't. */
  access?: TileAccess | null;
}

export type TileHover = { id: string; name: string; icon?: string };

export interface TileGroup {
  title?: string;
  ids: string[];
}

/** The tiles a grid of this kind holds, or the ones asked for by name. */
export function tilesOfKind<T extends { id: string; category: string }>(tiles: T[], kinds: TileKinds, only?: readonly string[]): T[] {
  if (only) return only.flatMap((id) => tiles.filter((t) => t.id === id));
  return kinds === "all" ? tiles : tiles.filter((t) => (kinds === "channels") === (t.category === CHANNELS));
}

export function IntegrationsScreen({
  tiles: allTiles,
  kinds,
  only,
  routeMode = false,
  minimal = false,
  pick,
  groups,
  lines,
  onTileHover,
  columns,
  searchAtEnd = false,
  hideSearch = false,
  query,
  onQueryChange,
  openId,
  onOpenIdChange,
  highlight,
  agentName = "your agent",
  overlay,
  notices,
  loading = false,
  list,
  onOtherKind,
  requestLabel = kinds === "channels" ? "Request an app" : "Request an integration",
  onRequest,
  cardFooter,
}: {
  /** Every tile there is, of both kinds: a search can point to the others. */
  tiles: AppTile[];
  kinds: TileKinds;
  /** Only these tiles, in this order. */
  only?: readonly string[];
  /** A page of its own, not a window's middle. */
  routeMode?: boolean;
  /** No request card and no word of it. */
  minimal?: boolean;
  /** Narrows what the grid starts with. */
  pick?: (tiles: AppTile[], searching: boolean) => AppTile[];
  /** Headed groups for the messaging apps. */
  groups?: TileGroup[];
  /** A line under a tile's name, by id. */
  lines?: Record<string, string>;
  onTileHover?: (tile: TileHover | null) => void;
  columns?: string;
  searchAtEnd?: boolean;
  hideSearch?: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  openId: string | null;
  onOpenIdChange: (id: string | null) => void;
  /** The tile a tour points at. */
  highlight?: string | false;
  agentName?: string;
  /** A tour over the screen. */
  overlay?: ReactNode;
  /** What to know before the grid. */
  notices?: ReactNode;
  loading?: boolean;
  /** Shown in place of the grid. Its rows open the same cards. */
  list?: ReactNode;
  /** Go to the other kind's window, searching for the same. */
  onOtherKind?: (query: string) => void;
  requestLabel?: string;
  onRequest?: () => void;
  /** Under an open card. */
  cardFooter?: (tile: AppTile) => ReactNode;
}) {
  const [browseAll, setBrowseAll] = useState(false);
  const tiles = tilesOfKind(allTiles, kinds, only);
  // With no box there is nothing to type or clear, so a search handed over
  // from the other kind doesn't filter the grid.
  const searchShown = !list && !hideSearch && showsTileSearch(kinds, tiles.length);
  // A window's grid is at most four across: at five a tile's name has no room.
  const gridColumns = columns ?? (routeMode ? undefined : "grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4");
  const activeQuery = searchShown ? query : "";
  const searching = activeQuery.trim() !== "";
  const typed = activeQuery.trim().toLowerCase();
  const visible = (pick ? pick(tiles, searching) : tiles).filter(
    (t) => (!t.extra || browseAll || searching || t.connected) && matchesQuery(activeQuery.trim(), t.name, t.keywords, t.category),
  );
  // The app somebody typed the name of comes first.
  const exact = searching ? visible.findIndex((t) => t.name.toLowerCase() === typed) : -1;
  if (exact > 0) visible.unshift(...visible.splice(exact, 1));

  const extraCount = tiles.filter((t) => t.extra).length;
  const open = tiles.find((t) => t.id === openId) ?? null;
  // A search that belongs in the other grid points there. Curated tiles name
  // first.
  const otherMatches =
    kinds === "all" || !searching
      ? []
      : tilesOfKind(allTiles, kinds === "channels" ? "integrations" : "channels")
          .filter((t) => matchesQuery(activeQuery.trim(), t.name, t.keywords))
          .sort((a, b) => Number(a.extra ?? false) - Number(b.extra ?? false));

  const searchBar = (
    <div className={(searchAtEnd ? "mt-4 " : "mb-5 ") + "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"}>
      <div className="relative w-full max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/60" />
        <input
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={extraCount > 0 ? `Search ${tiles.length} apps` : kinds === "channels" ? "Search messaging apps" : "Search apps"}
          aria-label={kinds === "channels" ? "Search messaging apps" : "Search apps"}
          className="h-10 w-full rounded-xl border border-border bg-card/40 pl-9 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60"
        />
      </div>
      {extraCount > 0 && !searching && (
        <button
          type="button"
          onClick={() => setBrowseAll((v) => !v)}
          className="inline-flex h-9 items-center rounded-lg border border-border bg-input/30 px-3 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted/40"
        >
          {browseAll ? "Show the essentials" : `Browse all ${tiles.length} apps`}
        </button>
      )}
    </div>
  );

  const grid = (shown: AppTile[]) => (
    <TileGrid tiles={shown} highlight={highlight} onOpen={onOpenIdChange} lines={lines} onHover={onTileHover} columns={gridColumns} />
  );
  const channels = visible.filter((t) => t.category === CHANNELS);
  const apps = visible.filter((t) => t.category !== CHANNELS);

  return (
    <div
      className={
        list
          ? "flex flex-col"
          : routeMode
            ? "h-full overflow-y-auto bg-background p-6 md:p-10"
            : // In a window this is the dialog's growing middle: the search
              // stays at the top, the request card at the bottom, and only the
              // results between them scroll. The dialog must be a flex column.
              "flex min-h-0 flex-1 flex-col"
      }
    >
      {overlay}
      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col">
        {routeMode && (
          <header className="mb-8 flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary ring-1 ring-primary/20">
              <Blocks className="size-5" />
            </div>
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-foreground">Integrations</h1>
              <p className="text-sm text-muted-foreground">
                Connect {agentName} to chat platforms and the services it works with.
              </p>
            </div>
          </header>
        )}

        {notices}

        {loading ? (
          <span className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading…
          </span>
        ) : (
          <>
            {searchShown && !searchAtEnd && searchBar}

            {/* The results take every spare row, so the request card always
                sits at the bottom. In a window this is the one part that
                scrolls; the padding keeps the tiles' rings clear of its
                edges. */}
            <div
              className={
                routeMode || list ? "flex flex-1 flex-col" : "-mx-1 flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-1"
              }
            >
              {list ?? (
                <>
                  {otherMatches.length > 0 && (
                    <OtherKindCard
                      to={kinds === "channels" ? "integrations" : "channels"}
                      tiles={otherMatches}
                      onGo={onOtherKind && (() => onOtherKind(activeQuery.trim()))}
                    />
                  )}
                  {channels.length > 0 && (
                    <div className="mb-8">
                      {kinds === "all" && <SectionTitle title="Ways to talk">The apps you text your agent from.</SectionTitle>}
                      {!groups || searching
                        ? grid(channels)
                        : grouped(channels, groups).map((group) => (
                            <div key={group.title ?? ""} className="mb-5 last:mb-0">
                              {/* An untitled group just orders the tiles. */}
                              {group.title && (
                                <h3 className="mb-2 text-[12.5px] font-medium text-muted-foreground">{group.title}</h3>
                              )}
                              {grid(group.tiles)}
                            </div>
                          ))}
                    </div>
                  )}
                  {apps.length > 0 && (
                    <div>
                      {kinds === "all" && <SectionTitle title="Integrations">{INTEGRATIONS_BLURB}</SectionTitle>}
                      {grid(apps)}
                    </div>
                  )}
                  {visible.length === 0 && otherMatches.length === 0 && searching && (
                    <div className="my-auto rounded-xl border border-dashed border-border bg-muted/10 px-4 py-6 text-center">
                      <p className="text-[13px] font-medium text-foreground">
                        No apps match &ldquo;{activeQuery.trim()}&rdquo;
                      </p>
                      {!minimal && (
                        <p className="mt-1 text-[12px] text-muted-foreground">
                          Don&apos;t see what you need? Use &ldquo;{requestLabel}&rdquo; below — requests directly shape
                          what we build next.
                        </p>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
            {searchShown && searchAtEnd && searchBar}
          </>
        )}

        {/* The card is the dialog: its own logo-and-name header is the title
            people see, except where it has none. */}
        <Dialog
          open={open !== null}
          onOpenChange={(next) => {
            if (!next) onOpenIdChange(null);
          }}
        >
          <DialogContent className="max-h-[85vh] w-full max-w-xl overflow-y-auto p-6">
            <button
              type="button"
              onClick={() => onOpenIdChange(null)}
              aria-label="Close"
              className="absolute right-3 top-3 z-10 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            >
              <X className="size-4" />
            </button>
            {open?.untitled ? (
              <DialogHeader>
                <DialogTitle>{open.name}</DialogTitle>
              </DialogHeader>
            ) : (
              <DialogTitle className="sr-only">{open?.name}</DialogTitle>
            )}
            {open?.card}
            {open && cardFooter?.(open)}
          </DialogContent>
        </Dialog>

        {!minimal && !list && (
          <div
            className={cn(
              "flex shrink-0 flex-col items-start gap-3 rounded-xl border border-dashed border-border bg-muted/10 px-4 py-4 sm:flex-row sm:items-center sm:justify-between",
              routeMode ? "mt-10" : "mt-4",
            )}
          >
            <div>
              <p className="text-[13px] font-medium text-foreground">
                {kinds === "channels" ? "Don’t see the app you text from?" : "Don’t see a tool you need?"}
              </p>
              <p className="mt-0.5 text-[12px] text-muted-foreground">Requests directly shape what we build next.</p>
            </div>
            <Button variant="outline" size="sm" onClick={onRequest}>
              {requestLabel}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function SectionTitle({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <h2 className="text-[15px] font-semibold text-foreground">{title}</h2>
      <p className="mb-3 mt-0.5 text-[13px] text-muted-foreground">{children}</p>
    </>
  );
}

/** The groups with their tiles, in order. What no group names goes in the last. */
function grouped(tiles: AppTile[], groups: TileGroup[]) {
  const sections = groups.map((g) => ({ title: g.title, tiles: g.ids.flatMap((id) => tiles.filter((t) => t.id === id)) }));
  const named = new Set(groups.flatMap((g) => g.ids));
  sections.at(-1)?.tiles.push(...tiles.filter((t) => !named.has(t.id)));
  return sections.filter((s) => s.tiles.length > 0);
}

/** "Google Workspace is in Integrations": what a grid of one kind shows when
 * the search matches the other kind, with the way there. */
function OtherKindCard({ to, tiles, onGo }: { to: "channels" | "integrations"; tiles: AppTile[]; onGo?: () => void }) {
  const names = tiles.slice(0, 2).map((t) => t.name);
  const more = tiles.length - names.length;
  const words = more > 0 ? `${names.join(", ")} and ${more} more` : names.join(" and ");
  const where = to === "integrations" ? "Integrations" : "Ways to talk";
  return (
    <div className="mb-6 flex flex-col items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex shrink-0 -space-x-2">
          {tiles.slice(0, 3).map((t) => (
            <ProviderIcon key={t.id} src={t.icon} alt="" className="size-8 rounded-lg ring-2 ring-card" />
          ))}
        </span>
        <span className="min-w-0">
          <span className="block text-[13px] font-medium text-foreground">
            {words} {tiles.length > 1 ? "are" : "is"} in {where}
          </span>
          <span className="mt-0.5 block text-[12px] text-muted-foreground">
            {to === "integrations"
              ? "Integrations are the apps your agents work with, shared by all of them."
              : "Ways to talk are the apps you text your agent from."}
          </span>
        </span>
      </div>
      {onGo && (
        <Button size="sm" onClick={onGo} className="shrink-0">
          Go to {where}
          <ArrowRight className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

function TileGrid({
  tiles,
  highlight,
  onOpen,
  lines,
  onHover,
  columns = "grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5",
}: {
  tiles: AppTile[];
  highlight?: string | false;
  onOpen: (id: string) => void;
  lines?: Record<string, string>;
  onHover?: (tile: TileHover | null) => void;
  columns?: string;
}) {
  return (
    <div className={"grid " + columns}>
      {tiles.map((tile) => (
        <button
          key={tile.id}
          type="button"
          id={tile.id === "google_workspace" ? "spotlight-google-workspace" : undefined}
          onClick={() => onOpen(tile.id)}
          onMouseEnter={onHover && (() => onHover(tile))}
          onMouseLeave={onHover && (() => onHover(null))}
          onFocus={onHover && (() => onHover(tile))}
          onBlur={onHover && (() => onHover(null))}
          className={
            // Phones stack the logo over the name: side by side, two across,
            // left the name too little room.
            "flex flex-col items-start gap-2 rounded-2xl border px-3 py-3 text-left transition-colors hover:border-primary/40 hover:bg-muted/20 sm:flex-row sm:items-center sm:gap-3 sm:px-4 sm:py-4 " +
            (highlight === tile.id ? "ring-2 ring-primary/50 " : "") +
            (tile.problem
              ? "border-amber-500/30 bg-amber-500/[0.04]"
              : tile.connected
                ? "border-emerald-500/25 bg-emerald-500/[0.03]"
                : "border-border bg-card/40") +
            (tile.locked ? " opacity-55 grayscale" : "")
          }
          data-tile={tile.id}
          data-locked={tile.locked ? "" : undefined}
        >
          {/* The dot badges the logo, never the name's line: beside the name
              it took the width a narrow tile needs. */}
          <span className="relative shrink-0">
            <ProviderIcon
              src={tile.icon}
              alt={tile.name}
              loading="lazy"
              className="size-10 rounded-xl"
              fallback={<LogoLetter name={tile.name} />}
            />
            {(tile.problem || tile.connected) && (
              <span
                data-connected-dot={tile.problem ? undefined : ""}
                data-problem-dot={tile.problem ? "" : undefined}
                className={cn(
                  "absolute -right-0.5 -top-0.5 size-2.5 rounded-full ring-2 ring-card",
                  tile.problem ? "bg-amber-400" : "bg-emerald-400",
                )}
              />
            )}
          </span>
          <span className="min-w-0">
            {/* Two lines, not an ellipsis, and a word too long for the line
                breaks rather than being clipped. */}
            <span data-tile-name="" className="line-clamp-2 break-words text-[14px] font-medium leading-snug text-foreground">
              {tile.name}
            </span>
            {tile.problem ? (
              <span className="block truncate text-[12px] text-amber-300/90">Needs attention</span>
            ) : tile.access ? (
              // Who can use it, when some agents can't: their faces and a
              // count, in place of the category.
              <span data-tile-access="" className="flex min-w-0 items-center gap-1.5 text-[12px] text-muted-foreground">
                {tile.access.agents.length > 0 && (
                  <span aria-hidden="true" className="flex shrink-0">
                    {tile.access.agents.slice(0, 3).map((agent, i) => (
                      <AgentAvatar
                        key={agent.id}
                        agent={agent}
                        className={"h-4 w-4 rounded-[5px] ring-[1.5px] ring-card" + (i > 0 ? " -ml-1" : "")}
                        textClassName="text-[9px]"
                      />
                    ))}
                  </span>
                )}
                <span className={"truncate" + (tile.access.agents.length === 0 ? " text-amber-300/90" : "")}>
                  {tile.access.line}
                </span>
              </span>
            ) : (
              <span className="block truncate text-[12px] text-muted-foreground/80">
                {lines?.[tile.id] ?? tile.line ?? (tile.category === CHANNELS ? "Messaging" : tile.category)}
              </span>
            )}
          </span>
        </button>
      ))}
    </div>
  );
}

/** A tile's access line, when some of today's agents can't use any of its
 * accounts; null otherwise. */
export function tileAccess(tileId: string, rows: ChannelRecord[], agents: Agent[]): TileAccess | null {
  const records = sharedRecordsForTile(tileId, rows);
  if (records.length === 0) return null;
  // An agent that can use any one of the card's accounts counts.
  const union: IntegrationAccess = {
    new_agents: records.some((r) => r.access.new_agents),
    agent_ids: [...new Set(records.flatMap((r) => r.access.agent_ids))],
  };
  const line = accessLine(union, agents);
  return line ? { agents: allowedAgents(union, agents), line } : null;
}

/** The connections an imported agent had. None come along, so each waits here
 * until it is connected again. */
export function ReconnectList({
  items,
  onOpen,
  onDismiss,
}: {
  items: { id: string; name: string; done: boolean }[];
  /** Opens an item's card. */
  onOpen?: (id: string) => void;
  onDismiss: () => void;
}) {
  const left = items.filter((i) => !i.done).length;
  if (left === 0) return null;
  return (
    <section aria-label="Connections to re-link" className="mb-4 rounded-lg border border-primary/30 bg-primary/5 px-3.5 py-3">
      <div className="mb-1 flex items-start justify-between gap-3">
        <p className="text-[13px] font-semibold text-foreground">
          Pick up where your old agent left off — {left} connection{left === 1 ? "" : "s"} to re-link
        </p>
        <button
          type="button"
          onClick={onDismiss}
          className="shrink-0 text-[12px] text-muted-foreground hover:text-foreground hover:underline"
        >
          Dismiss
        </button>
      </div>
      <p className="mb-2 text-[12px] leading-5 text-muted-foreground">
        Your imported agent used these. Credentials never migrate, so each needs a fresh connection below.
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {items.map((i) => (
          <li
            key={i.id}
            data-done={i.done ? "" : undefined}
            className={"flex items-center gap-1.5 text-[12px] " + (i.done ? "text-emerald-300" : "text-foreground")}
          >
            {i.done ? (
              <CheckCircle2 className="size-3.5" />
            ) : (
              <span className="inline-block size-3 rounded border border-primary/50" />
            )}
            {onOpen ? (
              <button type="button" onClick={() => onOpen(i.id)} className="font-mono hover:underline">
                {i.name}
              </button>
            ) : (
              <span className="font-mono">{i.name}</span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
