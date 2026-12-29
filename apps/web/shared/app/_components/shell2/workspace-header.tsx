"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { WorkspaceTabs, type NavItem } from "@azaris/ui/workspace-nav";
import { Globe, Loader2, MessagesSquare, MoreHorizontal, Pin, PinOff } from "lucide-react";

import { PlanBadge } from "@/app/_components/shell2/frame-extras";
import { useReviewCount } from "@/app/_components/shell2/use-review-counts";
import { useRoutineFailing, useUpdatesUnread } from "@/app/_components/shell2/use-tab-signals";
import { useTopBar } from "@/app/_components/shell2/use-top-bar";
import { isTabActive, useWorkspacePages, type WorkspacePage } from "@/app/_components/shell2/workspace-tabs";
import { useCurrentAgent } from "@/app/_hooks/app-context";
import { goHint, useShortcutHint, useShortcutsOn, withHint } from "@/app/_hooks/use-shortcut-hint";
import { MenuItem, MenuSurface, useContextMenu } from "@/app/_components/ui/menu";
import { agentStatusDot, agentStatusLabel, isBootingAfterCreate } from "@/lib/agent-status";
import { agentBadge } from "@/lib/main-agent";
import { prefetchPage } from "@/lib/queries/prefetch";
import { useChatColumnShown } from "@/lib/sidebar-layout";
import { splitTopBar, type TopBarPageId } from "@/lib/top-bar";
import { cn } from "@/lib/utils";
import { openWaysToTalk } from "@/lib/windows";
import { AgentAvatar } from "./agent-avatar";
import { AgentStartButton } from "./agent-start-button";
import { TabSignal, moreSignal } from "./tab-signal";

// The open agent's header: who it is on the left (click it for its settings),
// its pages as tabs, and its buttons on the right. Which pages are tabs and
// which wait in ⋯ is the owner's choice (lib/top-bar.ts): right-click a tab for
// "Remove from top bar", an item in ⋯ for "Add to top bar".
//
// With the sidebar's chats column on screen, that column names the agent and
// holds Updates above its chats, so the header leaves both out. A stopped
// agent's status and Start stay here.
//
// When the window narrows, the tabs are what give: the name and the buttons
// keep their size, and the tab strip scrolls sideways under a fade.
export function WorkspaceHeader({
  browserOpen = false,
  browserChecking = false,
  onToggleBrowser,
}: {
  browserOpen?: boolean;
  /** Whether this agent can have a browser is still being checked. */
  browserChecking?: boolean;
  /** Left out where there is no browser to show: the header has no globe. */
  onToggleBrowser?: () => void;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { agent, agentId, agents } = useCurrentAgent();
  const columnShown = useChatColumnShown();
  // Keyboard shortcuts: the tabs' and the globe's tooltips name their keys.
  const shortcutsOn = useShortcutsOn();
  const browserHint = useShortcutHint("browser");

  const kindBadge = agent ? agentBadge(agent, agents) : null;

  const [moreOpen, setMoreOpen] = useState(false);

  // The bar: Chat, then the pages the owner keeps there. ⋯ holds the rest.
  const workspacePages = useWorkspacePages();
  const { state: topBar, setPinned } = useTopBar();
  const { bar: tabs, more: moreTabs } = useMemo(
    () =>
      splitTopBar(
        workspacePages.filter((t) => !(columnShown && t.id === "updates")),
        topBar,
      ),
    [workspacePages, topBar, columnShown],
  );
  const showStatus = agent ? agent.status !== "live" && !isBootingAfterCreate(agent) : false;
  const reviewCount = useReviewCount(agentId ?? "");
  const updatesCount = useUpdatesUnread(agentId ?? "");
  const routineNeedsYou = useRoutineFailing(agentId ?? "");
  // The ⋯ items navigate with router.push, which never prefetches; opening
  // the menu is the hover moment for them.
  useEffect(() => {
    if (!moreOpen) return;
    for (const tab of moreTabs) router.prefetch(tab.href);
  }, [moreOpen, moreTabs, router]);
  // A page in ⋯ with something waiting puts a dot on ⋯, so moving Review,
  // Updates or Routine off the bar never hides what's waiting there.
  const { dot: moreDot, label: moreLabel } = moreSignal(moreTabs, {
    reviewCount,
    updatesCount,
    routineNeedsYou,
  });

  // Right-click moves a page. Chat has no menu of its
  // own and keeps the browser's. The anchor is the clicked tab or item, so
  // a scroll elsewhere (the chat streaming a reply) leaves the menu open.
  const barMenu = useContextMenu();
  const [barMenuTarget, setBarMenuTarget] = useState<PinTarget | null>(null);
  const moreItemMenu = useContextMenu();
  const [moreItemTarget, setMoreItemTarget] = useState<PinTarget | null>(null);
  const closeMore = () => {
    setMoreOpen(false);
    moreItemMenu.close();
  };

  const chatHref = agentId ? `/app/chat/${agentId}` : "/app";

  const pageById = useMemo(
    () => new Map([...tabs, ...moreTabs].map((t) => [t.id, t])),
    [tabs, moreTabs],
  );
  const activeTab = [...tabs, ...moreTabs].find((t) => isTabActive(t, pathname ?? ""));
  const toNavItem = (tab: WorkspacePage): NavItem<TopBarPageId> => {
    const hint = goHint(shortcutsOn, tab.id);
    return {
      id: tab.id,
      label: tab.label,
      icon: <tab.icon className="size-3.5" />,
      href: tab.id === "chat" ? chatHref : tab.href,
      title: hint ? withHint(tab.label, hint) : undefined,
      signal: (
        <TabSignal
          id={tab.id}
          reviewCount={reviewCount}
          updatesCount={updatesCount}
          routineNeedsYou={routineNeedsYou}
        />
      ),
    };
  };

  return (
    // The phone has a bar of its own (mobile-shell.tsx).
    <header className="hidden h-14 shrink-0 items-stretch border-b border-border bg-card/50 px-4 md:flex">
      {agent && (!columnShown || showStatus) && (
        <div className="mr-4 flex shrink-0 items-center gap-2.5">
          {!columnShown && (
            <button
              type="button"
              onClick={() => router.push("/app/settings/agent")}
              title="Agent settings"
              className="-ml-1.5 flex items-center gap-2.5 rounded-lg px-1.5 py-1 transition-colors hover:bg-muted/50"
            >
              <AgentAvatar
                agent={agent}
                className="h-8 w-8 rounded-xl"
                textClassName="text-[13px]"
              />
              {/* The name shows in full; the cap only stops a pathologically
                  long one from pushing the tabs out of the bar entirely. */}
              <span className="flex items-center gap-2.5">
                <span
                  title={agent.name}
                  className="max-w-[20rem] truncate text-[14px] font-semibold tracking-tight text-foreground"
                >
                  {agent.name}
                </span>
                {kindBadge && (
                  <span className="max-w-[10rem] truncate rounded-full border border-border bg-muted/40 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground/70">
                    {kindBadge}
                  </span>
                )}
              </span>
            </button>
          )}
          {/* Running is the normal state, so it goes unsaid: only a status worth
              noticing gets the dot and the word. */}
          {showStatus && (
            <>
              <span className="hidden shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground sm:flex">
                <span
                  className={cn("size-2 rounded-full", agentStatusDot(agent))}
                />
                {agentStatusLabel(agent)}
              </span>
              <AgentStartButton agent={agent} />
            </>
          )}
        </div>
      )}

      <WorkspaceTabs<TopBarPageId>
        label="Agent pages"
        items={tabs.map(toNavItem)}
        more={moreTabs.map(toNavItem)}
        activeId={activeTab?.id ?? null}
        // A route change inside a tab (one chat to another) still brings
        // the selected tab into view, as before.
        scrollKey={pathname}
        renderLink={({ item: _item, href, ...props }) => (
          <Link href={href} prefetch={true} {...props} />
        )}
        onItemIntent={(item) => prefetchPage(pageById.get(item.id)!.href, agentId)}
        onSelect={(item, source) => {
          if (source === "bar") {
            barMenu.close();
            return;
          }
          // The ⋯ items navigate with router.push (prefetched on open).
          router.push(pageById.get(item.id)!.href);
        }}
        onItemContextMenu={(item, el, e) => {
          // Chat has no menu of its own and keeps the browser's.
          if (item.id === "chat") return;
          setBarMenuTarget({ tab: pageById.get(item.id)!, el });
          barMenu.props.onContextMenu(e);
        }}
        onMenuItemContextMenu={(item, el, e) => {
          setMoreItemTarget({ tab: pageById.get(item.id)!, el });
          moreItemMenu.props.onContextMenu(e);
        }}
        menuOpen={moreOpen}
        onMenuOpenChange={(open) => (open ? setMoreOpen(true) : closeMore())}
        menuNestedOpen={moreItemMenu.open}
        moreLabel={moreLabel}
        moreTitle={moreTabs.map((t) => t.label).join(", ")}
        moreContent={
          <span className="relative flex">
            <MoreHorizontal className="size-4" />
            {moreDot && (
              <span className={cn("absolute -right-1 -top-0.5 size-1.5 rounded-full", moreDot)} />
            )}
          </span>
        }
        classNames={{
          nav: "relative flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          tab: TAB,
          more: "cursor-pointer",
          ...MENU_CLASSES,
        }}
        menuExtra={
          // Inside the ⋯ surface, so pressing it doesn't count as a press
          // outside ⋯; picking it closes both.
          moreItemMenu.open &&
          moreItemTarget && (
            <MenuSurface
              at={moreItemMenu.position}
              anchorEl={moreItemTarget.el}
              onClose={moreItemMenu.close}
              className="w-48"
            >
              <MenuItem
                icon={<Pin />}
                onSelect={() => {
                  closeMore();
                  setPinned(moreItemTarget.tab.id, true);
                }}
              >
                Add to top bar
              </MenuItem>
            </MenuSurface>
          )
        }
      />
      {barMenu.open && barMenuTarget && (
        <MenuSurface
          at={barMenu.position}
          anchorEl={barMenuTarget.el}
          onClose={barMenu.close}
          className="w-48"
        >
          <MenuItem
            icon={<PinOff />}
            onSelect={() => {
              barMenu.close();
              setPinned(barMenuTarget.tab.id, false);
            }}
          >
            Remove from top bar
          </MenuItem>
        </MenuSurface>
      )}

      <div className="ml-auto flex shrink-0 items-center gap-2 pl-3">
        <PlanBadge />
        {agent && (
          <button
            type="button"
            onClick={openWaysToTalk}
            className="flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <MessagesSquare className="size-3.5" />
            Ways to talk
          </button>
        )}
        {onToggleBrowser && (
          <button
            type="button"
            onClick={onToggleBrowser}
            disabled={browserChecking}
            title={browserOpen ? "Close browser" : withHint("Open browser", browserHint)}
            aria-pressed={browserOpen}
            className={cn(
              "flex h-8 w-8 items-center justify-center rounded-lg border transition-colors disabled:opacity-70",
              browserOpen
                ? "border-primary/40 bg-primary/10 text-foreground"
                : "border-border text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {browserChecking ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <Globe className="size-4" />
            )}
          </button>
        )}
      </div>
    </header>
  );
}

/** The page a right-click menu moves, and the element it opened from. */
type PinTarget = { tab: WorkspacePage; el: HTMLElement };

const TAB_BASE =
  "flex h-full shrink-0 items-center gap-1.5 whitespace-nowrap border-y-2 border-transparent px-3 text-[13px] font-medium transition-colors";
const TAB = (active: boolean) =>
  cn(
    TAB_BASE,
    active ? "border-b-primary text-foreground" : "text-muted-foreground hover:text-foreground",
  );

// The ⋯ menu, drawn as ui/menu.tsx draws one.
const MENU_CLASSES = {
  menu: "z-50 min-w-44 w-44 rounded-xl border border-border bg-card p-1.5 shadow-xl shadow-black/20",
  item: (active: boolean) =>
    cn(
      "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors",
      active
        ? "bg-primary/10 text-foreground"
        : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
    ),
  itemIcon: "flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5",
  itemLabel: "flex min-w-0 flex-1 items-center gap-2 truncate",
};
