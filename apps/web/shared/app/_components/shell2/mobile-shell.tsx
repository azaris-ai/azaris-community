"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronLeft, Globe, ChevronRight, MoreHorizontal, Pin, PinOff, Plus, Search } from "lucide-react";

import { AgentLimitBadge, PlanBadge } from "@/app/_components/shell2/frame-extras";
import { AccountMenu, PhoneFooter } from "@/app/_components/shell2/sidebar-footer";
import { useReviewCount } from "@/app/_components/shell2/use-review-counts";
import { useSidebarSections } from "@/app/_components/shell2/use-sidebar-sections";
import { useRoutineFailing, useUpdatesUnread } from "@/app/_components/shell2/use-tab-signals";
import { useTopBar } from "@/app/_components/shell2/use-top-bar";
import { CHANNELS_HREF, usePhonePages, type WorkspacePage } from "@/app/_components/shell2/workspace-tabs";
import { useAppContext, useCurrentAgent } from "@/app/_hooks/app-context";
import { MenuItem, MenuSurface, useLongPress } from "@/app/_components/ui/menu";
import { Sheet, SheetContent, SheetTitle } from "@/app/_components/ui/sheet";
import { agentStatusDot, agentStatusLabel } from "@/lib/agent-status";
import { agentBadge, mainAgentId } from "@/lib/main-agent";
import { prefetchPage } from "@/lib/queries/prefetch";
import { splitTopBar } from "@/lib/top-bar";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { openNewAgent, openWaysToTalk } from "@/lib/windows";
import { AgentAvatar } from "./agent-avatar";
import { groupBySection, orderVisibleAgents } from "./agent-groups";
import { AgentListSkeleton, AgentRow } from "./agent-row";
import { AgentStartButton } from "./agent-start-button";
import { MobileChatTitle } from "./mobile-chat-title";
import { TabSignal, moreSignal, signalLabel, type TabSignals } from "./tab-signal";

// The phone's frame. It shows one level at a time: the agents, an agent's
// conversations (mobile-agent-screen.tsx), and then the chat or a page under a
// slim bar. Every screen is md:hidden, and the desktop frame takes over from
// there.

/** A section's header on the phone: tap to fold or unfold. */
function MobileSectionHeader({
  name,
  collapsed,
  onToggle,
}: {
  name: string;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={!collapsed}
      className="mt-3 flex w-full items-center gap-1 rounded-lg px-3 py-2 text-left transition-colors active:bg-foreground/[0.05]"
    >
      <span className="min-w-0 truncate text-[14px] font-medium text-muted-foreground">{name}</span>
      {collapsed ? (
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
      ) : (
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground/70" />
      )}
    </button>
  );
}

/** The phone's first screen: every agent, like a messenger's list. */
export function MobileAgentHome({ onOpenAgent }: { onOpenAgent: (agentId: string) => void }) {
  const { agents, activeAgentId, loading } = useAppContext();
  const [query, setQuery] = useState("");

  // The same sections and order as the desktop sidebar. Touch can't drag, so
  // here an agent moves through its menu.
  const sectionsApi = useSidebarSections();
  const searching = query.trim().length > 0;
  const visible = useMemo(
    () => orderVisibleAgents(agents, query, sectionsApi.order),
    [agents, query, sectionsApi.order],
  );
  const sectionIds = useMemo(
    () => new Set(sectionsApi.sections.map((s) => s.id)),
    [sectionsApi.sections],
  );
  const grouped = useMemo(
    () => groupBySection(visible, sectionIds, sectionsApi.assignments),
    [visible, sectionIds, sectionsApi.assignments],
  );
  const unassigned = grouped.get(null) ?? [];
  const sectionsMenuFor = (agent: Agent) => {
    const id = sectionsApi.assignments[agent.id];
    return {
      sections: sectionsApi.sections.map((s) => ({ id: s.id, name: s.name })),
      currentSectionId: id && sectionIds.has(id) ? id : null,
      onMove: (sectionId: string | null) =>
        sectionsApi.moveAgent(agent.id, sectionId),
      onMoveToNew: () => {
        sectionsApi.createSectionFor(agent.id);
      },
    };
  };

  const mainBadgeId =
    agents.length > 1 ? mainAgentId(agents) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background md:hidden">
      <div className="flex items-center justify-between px-4 pb-2 pt-[calc(1rem+env(safe-area-inset-top))]">
        <AccountMenu compact />
        <button
          type="button"
          onClick={openNewAgent}
          title="New agent"
          aria-label="New agent"
          className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-border bg-card/40 text-foreground transition-colors hover:bg-muted"
        >
          <Plus className="size-4.5" />
          <AgentLimitBadge />
        </button>
      </div>

      <div className="px-4 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search"
            aria-label="Search agents"
            className="h-10 w-full rounded-xl border border-border bg-card/40 pl-9 pr-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1">
        {/* Flat while searching or with no sections; grouped otherwise,
            exactly as the desktop sidebar decides it. */}
        {(searching || sectionsApi.sections.length === 0) &&
          visible.map((agent) => (
            <AgentRow
              key={agent.id}
              agent={agent}
              active={agent.id === activeAgentId}
              showMainBadge={agent.id === mainBadgeId}
              onActivate={() => onOpenAgent(agent.id)}
              sectionsMenu={sectionsMenuFor(agent)}
            />
          ))}
        {!searching &&
          sectionsApi.sections.map((section) => {
            const members = grouped.get(section.id) ?? [];
            return (
              <div key={section.id}>
                <MobileSectionHeader
                  name={section.name}
                  collapsed={Boolean(section.collapsed)}
                  onToggle={() => sectionsApi.toggleCollapsed(section.id)}
                />
                {!section.collapsed &&
                  members.map((agent) => (
                    <AgentRow
                      key={agent.id}
                      agent={agent}
                      active={agent.id === activeAgentId}
                      showMainBadge={agent.id === mainBadgeId}
                      onActivate={() => onOpenAgent(agent.id)}
                      sectionsMenu={sectionsMenuFor(agent)}
                    />
                  ))}
              </div>
            );
          })}
        {/* The agents in no section, under the sections below a line, as
            on the desktop. */}
        {!searching && sectionsApi.sections.length > 0 && unassigned.length > 0 && (
          <div>
            <div aria-hidden className="mx-3 mb-2 mt-3 h-px bg-border" />
            {unassigned.map((agent) => (
              <AgentRow
                key={agent.id}
                agent={agent}
                active={agent.id === activeAgentId}
                showMainBadge={agent.id === mainBadgeId}
                onActivate={() => onOpenAgent(agent.id)}
                sectionsMenu={sectionsMenuFor(agent)}
              />
            ))}
          </div>
        )}
        {agents.length === 0 && loading && <AgentListSkeleton />}
        {agents.length === 0 && !loading && (
          <div className="px-2.5 py-4 text-[13px] text-muted-foreground/60">
            No agents yet. Create one with the + above.
          </div>
        )}
        {agents.length > 0 && visible.length === 0 && (
          <div className="px-2.5 py-4 text-[13px] text-muted-foreground/60">
            No agents match &ldquo;{query.trim()}&rdquo;.
          </div>
        )}
      </div>

      <PhoneFooter />
    </div>
  );
}

/** The phone's bar over a chat or a page: back to the agent's conversations, and
 * the open conversation with its menu, or on a page the agent (tap for its
 * settings). Start is there when the agent is down. */
export function MobileWorkspaceTop({
  onBack,
  onConversationDeleted,
  onOpenBrowser,
}: {
  onBack: () => void;
  /** The chat's open conversation was deleted or archived from its title
   * menu. */
  onConversationDeleted: () => void;
  /** Left out where there is no browser to show. */
  onOpenBrowser?: () => void;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { agent, agents } = useCurrentAgent();
  const inChat = pathname?.startsWith("/app/chat") ?? false;

  const kindBadge = agent ? agentBadge(agent, agents) : null;

  return (
    <div className="flex h-[calc(3rem+env(safe-area-inset-top))] shrink-0 items-center gap-1 border-b border-border bg-card/50 px-2 pt-[env(safe-area-inset-top)] md:hidden">
      <button
        type="button"
        onClick={onBack}
        aria-label="Back to conversations"
        className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
      >
        <ChevronLeft className="size-5" />
      </button>

      {agent && (
        <>
          {inChat ? (
            <MobileChatTitle agent={agent} onDeleted={onConversationDeleted} />
          ) : (
            <button
              type="button"
              onClick={() => router.push("/app/settings/agent")}
              className="flex min-w-0 items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-muted/50"
            >
              <AgentAvatar agent={agent} className="h-7 w-7 rounded-lg" textClassName="text-[12px]" />
              {/* The name first. The badge gives way. */}
              <span className="flex min-w-0 items-center gap-2 overflow-hidden">
                <span className="max-w-full shrink-0 truncate text-[14px] font-semibold text-foreground">
                  {agent.name}
                </span>
                {kindBadge && (
                  <span className="min-w-0 truncate rounded-full border border-border bg-muted/40 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground/70">
                    {kindBadge}
                  </span>
                )}
              </span>
            </button>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <PlanBadge phone />
            {/* Running goes unsaid, as in the desktop header. */}
            {agent.status !== "live" && (
              <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    agentStatusDot(agent),
                  )}
                />
                {agentStatusLabel(agent)}
              </span>
            )}
            <AgentStartButton agent={agent} />
            {onOpenBrowser && (
              <button
                type="button"
                onClick={onOpenBrowser}
                aria-label="Open browser"
                className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              >
                <Globe className="size-4" />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const CHIP =
  "inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-card/60 px-3 py-2 text-[14px] font-medium text-foreground/90 transition-colors active:bg-muted/50";
/** The strip fades out into More, so a chip half under it reads as more to
 * scroll to, not as covered. The strip's end padding (pr-6) is as wide as
 * the fade: scrolled to the end, or short enough to fit, no chip is faded. */
const STRIP_FADE = "linear-gradient(to right, #000 calc(100% - 24px), transparent)";

/** A held chip: the page its menu moves and where to draw the menu. */
type HeldChip = { page: WorkspacePage; el: HTMLElement; rect: DOMRect };

/** The agent's pages over its conversations: the pinned ones in a row that
 * scrolls (the desktop bar's own choice), and More, fixed beside it, for the
 * rest. A page carries its signal wherever it sits, and More has a dot for what
 * waits inside it. */
export function MobilePageChips() {
  const { agentId } = useCurrentAgent();
  const [moreOpen, setMoreOpen] = useState(false);
  const [held, setHeld] = useState<HeldChip | null>(null);
  const signals: TabSignals = {
    reviewCount: useReviewCount(agentId ?? ""),
    updatesCount: useUpdatesUnread(agentId ?? ""),
    routineNeedsYou: useRoutineFailing(agentId ?? ""),
  };
  // Chat is the list itself, never a chip.
  const phonePages = usePhonePages();
  const { state: topBar, setPinned } = useTopBar();
  const { bar: chips, more } = useMemo(
    () => splitTopBar(phonePages.filter((p) => p.id !== "chat"), topBar),
    [phonePages, topBar],
  );
  const { dot: moreDot, label: moreLabel } = moreSignal(more, signals);
  // Pinning the last page in the sheet empties it, and the sheet goes too.
  useEffect(() => {
    if (more.length === 0) setMoreOpen(false);
  }, [more.length]);

  const openChannels = () => {
    setMoreOpen(false);
    openWaysToTalk();
  };

  return (
    <nav aria-label="Agent pages" className="flex items-center pb-2 pt-1">
      <div
        style={{ maskImage: STRIP_FADE, WebkitMaskImage: STRIP_FADE }}
        className="flex min-w-0 flex-1 gap-2 overflow-x-auto pl-2 pr-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {chips.map((page) => (
          <PageChip
            key={page.id}
            page={page}
            signals={signals}
            onChannels={openChannels}
            onHold={(el) => setHeld({ page, el, rect: el.getBoundingClientRect() })}
          />
        ))}
      </div>
      {/* Outside the strip, so it never scrolls out of sight. */}
      {more.length > 0 && (
        <button
          type="button"
          onClick={() => setMoreOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          aria-label={moreLabel}
          className={cn(CHIP, "mr-2")}
        >
          <MoreHorizontal className="size-[15px]" />
          More
          {moreDot && <span className={cn("size-2 shrink-0 rounded-full", moreDot)} />}
        </button>
      )}

      {/* On the page, not in the list, so nothing around it can move or clip
          it. */}
      {held &&
        createPortal(
          <MenuSurface
            anchorRect={held.rect}
            anchorEl={held.el}
            side="bottom"
            align="start"
            onClose={() => setHeld(null)}
            aria-label={held.page.label}
            className="w-52"
          >
            <MenuItem
              icon={<PinOff />}
              onSelect={() => {
                setHeld(null);
                setPinned(held.page.id, false);
              }}
            >
              Remove from top bar
            </MenuItem>
          </MenuSurface>,
          document.body,
        )}

      <Sheet open={moreOpen && more.length > 0} onOpenChange={setMoreOpen}>
        {/* Capped and scrolling: every page can be in More, and that is taller
            than a small phone. */}
        <SheetContent
          side="bottom"
          className="max-h-[85dvh] overflow-y-auto rounded-t-2xl p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]"
        >
          <SheetTitle className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-[0.15em] text-muted-foreground/60">
            More
          </SheetTitle>
          <ul className="space-y-0.5">
            {more.map((page) => (
              <li key={page.id} className="flex items-center gap-1">
                <PageLink
                  page={page}
                  onChannels={openChannels}
                  onClick={() => setMoreOpen(false)}
                  aria-label={withSignal(page, signals)}
                  className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-3 text-left text-[15px] font-medium text-foreground/90 transition-colors active:bg-muted/50"
                >
                  <page.icon className="size-[18px] shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{page.label}</span>
                  <TabSignal id={page.id} {...signals} size="chip" />
                </PageLink>
                {/* Touch has no right-click, and a hold here would be a
                    secret: the pin is the way onto the row. */}
                <button
                  type="button"
                  onClick={() => setPinned(page.id, true)}
                  aria-label={`Add ${page.label} to top bar`}
                  title="Add to top bar"
                  className="flex size-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors active:bg-muted/50 active:text-foreground"
                >
                  <Pin className="size-[18px]" />
                </button>
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>
    </nav>
  );
}

/** "Review, 3 to review": a chip's or row's name with its signal, or
 * undefined to leave the name to its text. */
function withSignal(page: WorkspacePage, signals: TabSignals): string | undefined {
  const signal = signalLabel(page.id, signals);
  return signal ? `${page.label}, ${signal}` : undefined;
}

/** A page's link, or for Ways to talk, which has no address, a button. */
function PageLink({
  page,
  onChannels,
  onClick,
  ...rest
}: {
  page: WorkspacePage;
  onChannels: () => void;
} & React.HTMLAttributes<HTMLElement>) {
  const { agentId } = useCurrentAgent();
  if (page.href === CHANNELS_HREF) {
    return (
      <button
        type="button"
        {...rest}
        onClick={(e) => {
          onClick?.(e);
          onChannels();
        }}
      />
    );
  }
  return (
    <Link
      href={page.href}
      prefetch={true}
      onTouchStart={() => prefetchPage(page.href, agentId)}
      onClick={onClick}
      {...rest}
    />
  );
}

/** One pinned page in the row. Holding it (a right-click on a wider screen)
 * offers "Remove from top bar". iPhone Safari raises no contextmenu for a
 * held link, only its own link preview, so the hold is timed here
 * (useLongPress) and the preview is switched off; the finger lifting after a
 * hold must not open the page. */
function PageChip({
  page,
  signals,
  onChannels,
  onHold,
}: {
  page: WorkspacePage;
  signals: TabSignals;
  onChannels: () => void;
  onHold: (el: HTMLElement) => void;
}) {
  const target = useRef<HTMLElement | null>(null);
  const press = useLongPress(() => {
    if (target.current) onHold(target.current);
  });
  return (
    <PageLink
      page={page}
      onChannels={onChannels}
      aria-label={withSignal(page, signals)}
      {...press.handlers}
      onPointerDown={(e) => {
        target.current = e.currentTarget;
        press.handlers.onPointerDown(e);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        onHold(e.currentTarget);
      }}
      // No click under the lifting finger, and no mousedown to close the
      // menu it just opened.
      onTouchEnd={(e) => {
        if (press.held.current) e.preventDefault();
      }}
      onClickCapture={(e) => {
        if (!press.held.current) return;
        press.held.current = false;
        e.preventDefault();
        e.stopPropagation();
      }}
      className={cn(CHIP, "select-none [-webkit-touch-callout:none]")}
    >
      <page.icon className="size-[15px]" />
      {page.label}
      <TabSignal id={page.id} {...signals} size="chip" />
    </PageLink>
  );
}
