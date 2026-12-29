"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Bell, MoreHorizontal, Plus, Search, SquarePen } from "lucide-react";

import { useAgentActions } from "@/app/_components/shell2/agent-actions";
import { useConversationControls, useOpenAgent } from "@/app/_components/shell2/conversation-controls";
import { AgentLimitBadge, ChatsNotice } from "@/app/_components/shell2/frame-extras";
import { SidebarFooter } from "@/app/_components/shell2/sidebar-footer";
import type { useSidebarSections } from "@/app/_components/shell2/use-sidebar-sections";
import { useUpdatesUnread } from "@/app/_components/shell2/use-tab-signals";
import { useAgentActivity, useAnyAgentWorking } from "@/app/_components/shell2/use-working-agents";
import { useWorkspacePages } from "@/app/_components/shell2/workspace-tabs";
import { useAppContext } from "@/app/_hooks/app-context";
import { useUnreadTotal, useUnreadTotals } from "@/app/_hooks/use-chat-sessions";
import { MenuSurface, useLongPress } from "@/app/_components/ui/menu";
import { ShimmerText } from "@/app/_components/ui/shimmer-text";
import { agentStatusLabel, isBootingAfterCreate } from "@/lib/agent-status";
import { agentBadge } from "@/lib/main-agent";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/lib/windows";
import { AgentAvatar } from "./agent-avatar";
import { AgentConversations } from "./agent-conversations";
import { groupBySection, orderVisibleAgents } from "./agent-groups";
import { useAgentMenu, type AgentSectionsMenu } from "./agent-menu";
import { TREE_HOVER, TREE_SELECTED } from "./agent-row";

// The faces sidebar: every agent as a face with its name under it, beside the
// open agent's chats, so switching agents never moves the list and a long list
// of chats never pushes the agents out of view. A face's right-click has the
// agent's menu, and the sidebar's foot sits as icons under the faces. A folded
// section is a single tile of small faces with the section's unread total. The
// chats column is also the second of the two-column layout.

type SectionsApi = ReturnType<typeof useSidebarSections>;

/** A run of faces in the column: a section, the agents in none, or (with no
 * sections at all) everyone. */
interface FaceGroup {
  key: string;
  /** Shown above the faces; null for the agents in no section, and for
   * everyone when there are no sections. */
  name: string | null;
  agents: Agent[];
  collapsed: boolean;
  toggle: (() => void) | null;
}

export function AgentRailSidebar({
  agent,
  sectionsApi,
  focusActive = false,
  motion,
}: {
  /** The open agent: its chats fill the column beside the faces. */
  agent: Agent;
  /** The sidebar's agent sections, shared with the full list. */
  sectionsApi: SectionsApi;
  /** Arrived from the full list: focus the open agent's face. */
  focusActive?: boolean;
  /** The swap with the full list: the faces come in from the left and the
   * chats from the right, or both slide away. */
  motion?: "in" | "out";
}) {
  const { agents } = useAppContext();
  const openAgent = useOpenAgent();
  // A face that moves into a new section is drawn anew there, so the section's
  // name is asked for here.
  const [newSection, setNewSection] = useState<{ id: string; rect?: DOMRect } | null>(null);

  const groups = useMemo<FaceGroup[]>(() => {
    const visible = orderVisibleAgents(agents, "", sectionsApi.order);
    if (sectionsApi.sections.length === 0) {
      return [{ key: "all", name: null, agents: visible, collapsed: false, toggle: null }];
    }
    const ids = new Set(sectionsApi.sections.map((s) => s.id));
    const grouped = groupBySection(visible, ids, sectionsApi.assignments);
    const out: FaceGroup[] = sectionsApi.sections.map((s) => ({
      key: s.id,
      name: s.name,
      agents: grouped.get(s.id) ?? [],
      collapsed: Boolean(s.collapsed),
      toggle: () => sectionsApi.toggleCollapsed(s.id),
    }));
    // The agents in no section: after a line, with no name, so never folded.
    out.push({
      key: "unassigned",
      name: null,
      agents: grouped.get(null) ?? [],
      collapsed: false,
      toggle: null,
    });
    // An empty section has no faces to show.
    return out.filter((g) => g.agents.length > 0);
  }, [agents, sectionsApi]);

  // Focus follows the swaps that remove the focused control: arriving from
  // the full list lands on the open agent's face, and folding or unfolding
  // a section lands on what replaced its header or tile.
  const navRef = useRef<HTMLElement>(null);
  const arrived = useRef(false);
  useEffect(() => {
    if (!focusActive || arrived.current) return;
    arrived.current = true;
    const nav = navRef.current;
    // The open agent's face, or its folded section's tile.
    (
      nav?.querySelector<HTMLElement>('[aria-current="true"]') ??
      nav?.querySelector<HTMLElement>('[aria-expanded="false"]')
    )?.focus();
  }, [focusActive]);
  const focusGroup = useRef<string | null>(null);
  useEffect(() => {
    const key = focusGroup.current;
    if (!key) return;
    focusGroup.current = null;
    navRef.current?.querySelector<HTMLElement>(`[data-group="${CSS.escape(key)}"]`)?.focus();
  });
  const toggleGroup = (g: FaceGroup) => {
    focusGroup.current = g.key;
    g.toggle?.();
  };

  return (
    <aside
      className={cn(
        "hidden w-80 shrink-0 border-r border-border bg-card md:flex",
        motion === "out" && "faces-rail-out",
      )}
    >
      <nav
        ref={navRef}
        aria-label="Agents"
        className={cn(
          "flex w-[76px] shrink-0 flex-col border-r border-border bg-background/30",
          motion === "in" && "faces-rail-in",
        )}
      >
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1 pb-2 pt-2.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {groups.map((g, i) => (
            <div key={g.key} className="flex flex-col items-center">
              {g.name !== null && !g.collapsed && g.toggle ? (
                <button
                  type="button"
                  data-group={g.key}
                  onClick={() => toggleGroup(g)}
                  title={`Collapse ${g.name}`}
                  aria-expanded="true"
                  className={cn(
                    "w-full truncate rounded-md px-1 py-0.5 text-center text-[10.5px] font-semibold text-muted-foreground/80 transition-colors hover:text-foreground",
                    i > 0 && "mt-1.5",
                  )}
                >
                  {g.name}
                </button>
              ) : (
                i > 0 && <div aria-hidden className="my-1.5 h-px w-7 bg-foreground/10" />
              )}
              {g.collapsed && g.toggle ? (
                <FolderTile
                  groupKey={g.key}
                  name={g.name ?? ""}
                  agents={g.agents}
                  active={g.agents.some((a) => a.id === agent.id)}
                  onOpen={() => toggleGroup(g)}
                />
              ) : (
                g.agents.map((a) => (
                  <RailFace
                    key={a.id}
                    agent={a}
                    active={a.id === agent.id}
                    sectionsApi={sectionsApi}
                    onClick={() => void openAgent(a.id)}
                    onNewSection={(id, rect) => setNewSection({ id, rect })}
                  />
                ))
              )}
            </div>
          ))}
          <div className="flex justify-center pt-1.5">
            <button
              type="button"
              onClick={openNewAgent}
              title="New agent"
              aria-label="New agent"
              className="relative flex size-8 items-center justify-center rounded-[10px] border border-dashed border-muted-foreground/40 text-muted-foreground transition-colors hover:border-muted-foreground hover:text-foreground"
            >
              <Plus className="size-4" />
              <AgentLimitBadge />
            </button>
          </div>
        </div>
        <SidebarFooter compact />
      </nav>

      <ChatColumn
        key={agent.id}
        agent={agent}
        sectionsApi={sectionsApi}
        besideFaces
        className={motion === "in" ? "faces-chats-in" : motion === "out" ? "faces-chats-out" : undefined}
      />

      {newSection && (
        <NameBox
          rect={newSection.rect}
          label="Name the new section"
          initial="New section"
          onSave={(name) => sectionsApi.renameSection(newSection.id, name)}
          onClose={() => setNewSection(null)}
        />
      )}
    </aside>
  );
}

/** The open agent's chats: who it is, a new-chat button, a search, and the whole
 * list. Keyed by agent, so the search starts empty for each. */
export function ChatColumn({
  agent,
  sectionsApi,
  className,
  besideFaces = false,
}: {
  agent: Agent;
  sectionsApi: SectionsApi;
  className?: string;
  /** The faces' own foot has room for icons only, so a notice goes under the
   * chats. Beside the full list, that list's foot has it. */
  besideFaces?: boolean;
}) {
  const router = useRouter();
  const moreRef = useRef<HTMLButtonElement>(null);
  const menu = useAgentMenuWithNameBox(agent, sectionsApi, moreRef, "bottom");
  const pathname = usePathname() ?? "";
  const { agents } = useAppContext();
  const controls = useConversationControls(agent.id);
  const activity = useAgentActivity(agent.id);
  const working = activity !== "idle";
  const [query, setQuery] = useState("");
  // While the column is on screen it carries what the header then leaves out:
  // the agent's name, which opens its settings, and Updates.
  const kindBadge = agentBadge(agent, agents);
  const updatesTab = useWorkspacePages().find((t) => t.id === "updates");
  const updatesCount = useUpdatesUnread(updatesTab ? agent.id : "");
  const onUpdates = updatesTab ? pathname.startsWith(updatesTab.href) : false;
  // A chat is "open" only while the chat, or Speak, is on screen.
  const onChat = pathname.startsWith("/app/chat") || pathname.startsWith("/app/azaris");
  // Under the name only when there is something to say: the agent is busy, or
  // not simply running.
  const live = agent.status === "live";
  const needsYou = live && activity === "needs_you";
  const status = !live
    ? isBootingAfterCreate(agent)
      ? "Creating…"
      : agentStatusLabel(agent)
    : needsYou
      ? "Needs you"
      : working
        ? "Working…"
        : "";

  return (
    <section
      aria-label={`${agent.name} chats`}
      className={cn("flex min-w-0 flex-1 flex-col", className)}
    >
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border pl-1.5 pr-1.5">
        <button
          type="button"
          onClick={() => router.push("/app/settings/agent")}
          title="Agent settings"
          className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-foreground/[0.05]"
        >
          <AgentAvatar
            agent={agent}
            working={live && working}
            needsYou={needsYou}
            className="h-7 w-7 rounded-lg"
            textClassName="text-[12px]"
          />
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-[14px] font-semibold tracking-tight text-foreground">
                {agent.name}
              </span>
              {kindBadge && (
                <span className="max-w-[6rem] shrink-0 truncate rounded-full border border-border bg-muted/40 px-1.5 py-px text-[9px] font-medium uppercase tracking-wide text-muted-foreground/70">
                  {kindBadge}
                </span>
              )}
            </span>
            {needsYou ? (
              <ShimmerText tone="amber" className="block text-[11.5px] font-medium">
                {status}
              </ShimmerText>
            ) : (
              status && <span className="block truncate text-[11.5px] text-muted-foreground">{status}</span>
            )}
          </span>
        </button>
        <button
          ref={moreRef}
          type="button"
          onClick={(e) => menu.props.onContextMenu(e)}
          title="More"
          aria-label={`${agent.name} options`}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <MoreHorizontal className="size-4" />
        </button>
        <button
          type="button"
          onClick={controls.startNew}
          title="New chat"
          aria-label="New chat"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <SquarePen className="size-4" />
        </button>
      </div>
      {updatesTab && (
        <div className="border-b border-border px-1.5 py-1.5">
          <Link
            href={updatesTab.href}
            prefetch={true}
            aria-current={onUpdates ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] transition-colors",
              onUpdates ? cn(TREE_SELECTED, "text-foreground") : cn(TREE_HOVER, "text-foreground/85"),
            )}
          >
            <Bell className="size-4 shrink-0 text-muted-foreground" />
            <span className={cn("min-w-0 flex-1 truncate", updatesCount > 0 && "font-medium text-foreground")}>
              Updates
            </span>
            {updatesCount > 0 && (
              <span
                aria-label={`${updatesCount} new`}
                className="inline-flex min-w-[18px] shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-[18px] text-primary-foreground"
              >
                {updatesCount > 99 ? "99+" : updatesCount}
              </span>
            )}
          </Link>
        </div>
      )}
      <div className="px-2.5 pb-1.5 pt-2.5">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/60" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") setQuery("");
            }}
            placeholder="Search chats and messages"
            aria-label={`Search chats and messages, ${agent.name}'s first`}
            className="h-9 w-full rounded-xl border border-border bg-background/40 pl-8 pr-3 text-[13.5px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
        <AgentConversations
          agentId={agent.id}
          activeKey={controls.activeKey}
          highlight={onChat}
          onSelect={controls.select}
          onRemove={controls.remove}
          onNew={controls.startNew}
          variant="column"
          query={query}
        />
      </div>
      {besideFaces && <ChatsNotice />}
      {menu.element}
    </section>
  );
}

/** One agent in the column: its face, its name under it, a pulsing dot while it
 * works and its unread count. */
function RailFace({
  agent,
  active,
  sectionsApi,
  onClick,
  onNewSection,
}: {
  agent: Agent;
  active: boolean;
  sectionsApi: SectionsApi;
  onClick: () => void;
  /** It just moved into a new section, which needs a name. */
  onNewSection: (sectionId: string, rect?: DOMRect) => void;
}) {
  const faceRef = useRef<HTMLButtonElement>(null);
  const menu = useAgentMenuWithNameBox(agent, sectionsApi, faceRef, "right", (id) =>
    onNewSection(id, faceRef.current?.getBoundingClientRect()),
  );
  const press = useLongPress(menu.openAt);
  const activity = useAgentActivity(agent.id);
  const working = activity !== "idle";
  const needsYou = activity === "needs_you" && agent.status === "live";
  const unread = useUnreadTotal(agent.id);
  const status =
    agent.status === "live"
      ? null
      : isBootingAfterCreate(agent)
        ? "Creating…"
        : agentStatusLabel(agent);
  const label = [
    agent.name,
    status,
    needsYou ? "needs you" : working ? "working" : null,
    unread > 0 ? `${unread} unread` : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <>
      <button
        ref={faceRef}
        type="button"
        onClick={() => {
          // The tap that ends a hold opened the menu.
          if (press.held.current) press.held.current = false;
          else onClick();
        }}
        {...menu.props}
        {...press.handlers}
        aria-label={label}
        aria-current={active ? "true" : undefined}
        title={status ? `${agent.name} · ${status}` : agent.name}
        className={cn(
          "group relative flex w-[68px] flex-col items-center gap-0.5 rounded-xl px-1 pb-1 pt-1.5 transition-colors",
          active ? TREE_SELECTED : TREE_HOVER,
        )}
      >
        {active && (
          <span
            aria-hidden
            className="absolute -left-1 top-3 h-5 w-1 rounded-r-full bg-primary motion-safe:animate-[fade-in_200ms_ease-out_backwards]"
          />
        )}
        <span className={cn("relative", status && "opacity-50")}>
          <AgentAvatar
            agent={agent}
            working={working && agent.status === "live"}
            needsYou={needsYou}
            className="h-8 w-8 rounded-[10px]"
            textClassName="text-[13px]"
          />
          {/* The waving hand is the signal when the agent needs you. */}
          {working && !needsYou && (
            <span
              aria-hidden
              className="absolute -right-0.5 -top-0.5 size-2 animate-pulse rounded-full bg-primary ring-2 ring-card"
            />
          )}
          {unread > 0 && <CountBadge count={unread} />}
        </span>
        <span
          className={cn(
            "max-w-full truncate text-[11px] leading-[13px]",
            active ? "font-medium text-foreground" : "text-muted-foreground group-hover:text-foreground",
          )}
        >
          {agent.name}
        </span>
      </button>
      {menu.element}
    </>
  );
}

/** The agent's menu where there is no row to rename in: a rename, or the name of
 * the section "Move to new section" makes, is asked for in a NameBox beside the
 * anchor. An anchor that moves with its agent hands the section to
 * `onNewSection` instead. */
function useAgentMenuWithNameBox(
  agent: Agent,
  sectionsApi: SectionsApi,
  anchor: RefObject<HTMLElement | null>,
  side: "right" | "bottom",
  onNewSection?: (sectionId: string) => void,
) {
  const [naming, setNaming] = useState<{ kind: "agent" } | { kind: "section"; id: string } | null>(null);
  const { rename } = useAgentActions(agent);
  const sectionIds = new Set(sectionsApi.sections.map((s) => s.id));
  const assigned = sectionsApi.assignments[agent.id];
  const sectionsMenu: AgentSectionsMenu = {
    sections: sectionsApi.sections.map((s) => ({ id: s.id, name: s.name })),
    currentSectionId: assigned && sectionIds.has(assigned) ? assigned : null,
    onMove: (sectionId) => sectionsApi.moveAgent(agent.id, sectionId),
    onMoveToNew: () => {
      const id = sectionsApi.createSectionFor(agent.id);
      if (onNewSection) onNewSection(id);
      else setNaming({ kind: "section", id });
    },
  };
  const menu = useAgentMenu(agent, sectionsMenu, { onRename: () => setNaming({ kind: "agent" }) });
  const element = (
    <>
      {menu.element}
      {naming && (
        <NameBox
          anchor={anchor.current}
          side={side}
          label={naming.kind === "agent" ? `Rename ${agent.name}` : "Name the new section"}
          initial={naming.kind === "agent" ? agent.name : "New section"}
          onSave={(name) => {
            if (naming.kind === "agent") rename(name);
            else sectionsApi.renameSection(naming.id, name);
          }}
          onClose={() => setNaming(null)}
        />
      )}
    </>
  );
  return { props: menu.props, openAt: menu.openAt, element };
}

/** A name asked for beside a face: Enter saves, Escape or a click away
 * leaves it as it was. */
function NameBox({
  anchor,
  rect,
  side = "right",
  label,
  initial,
  onSave,
  onClose,
}: {
  anchor?: HTMLElement | null;
  /** Where to draw it, for an anchor that is gone. */
  rect?: DOMRect;
  side?: "right" | "bottom";
  label: string;
  initial: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <MenuSurface
      anchorRect={rect ?? anchor?.getBoundingClientRect()}
      anchorEl={anchor}
      side={side}
      onClose={onClose}
      role="dialog"
      aria-label={label}
      className="w-56 p-2"
    >
      <div className="px-1 pb-1.5 text-[11.5px] font-medium text-muted-foreground">{label}</div>
      <input
        ref={inputRef}
        value={value}
        maxLength={60}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSave(value);
            onClose();
          }
        }}
        aria-label={label}
        className="h-8 w-full rounded-lg border border-border bg-background/60 px-2.5 text-[13px] text-foreground outline-none focus:border-primary/60"
      />
    </MenuSurface>
  );
}

/** A collapsed section: up to four small faces in one tile, the section's
 * name under it, its unread total and a dot while any of its agents works.
 * Opening it unfolds the section here and in the full list. */
function FolderTile({
  groupKey,
  name,
  agents,
  active,
  onOpen,
}: {
  groupKey: string;
  name: string;
  agents: Agent[];
  /** The open agent is inside. */
  active: boolean;
  onOpen: () => void;
}) {
  const ids = agents.map((a) => a.id);
  const working = useAnyAgentWorking(ids);
  const unread = useUnreadTotals(ids);
  const count = agents.length === 1 ? "1 agent" : `${agents.length} agents`;
  const label = [name, count, unread > 0 ? `${unread} unread` : null, "collapsed"]
    .filter(Boolean)
    .join(", ");

  return (
    <button
      type="button"
      data-group={groupKey}
      onClick={onOpen}
      aria-label={label}
      aria-expanded="false"
      title={`Open ${name}`}
      className={cn(
        "group relative flex w-[68px] flex-col items-center gap-0.5 rounded-xl px-1 pb-1 pt-1.5 transition-colors",
        active ? TREE_SELECTED : TREE_HOVER,
      )}
    >
      {active && (
        <span
          aria-hidden
          className="absolute -left-1 top-3 h-5 w-1 rounded-r-full bg-primary motion-safe:animate-[fade-in_200ms_ease-out_backwards]"
        />
      )}
      <span className="relative grid size-8 grid-cols-2 gap-[2px] rounded-[10px] bg-foreground/[0.06] p-1 ring-1 ring-foreground/10">
        {agents.slice(0, 4).map((a) => (
          <AgentAvatar
            key={a.id}
            agent={a}
            className="h-[11px] w-[11px] rounded-[3px]"
            textClassName="text-[6px]"
          />
        ))}
        {working && (
          <span
            aria-hidden
            className="absolute -right-0.5 -top-0.5 size-2 animate-pulse rounded-full bg-primary ring-2 ring-card"
          />
        )}
        {unread > 0 && <CountBadge count={unread} />}
      </span>
      <span className="max-w-full truncate text-[11px] leading-[13px] text-muted-foreground group-hover:text-foreground">
        {name}
      </span>
    </button>
  );
}

function CountBadge({ count }: { count: number }) {
  return (
    <span
      aria-hidden
      className="absolute -bottom-1 -right-1.5 inline-flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[9.5px] font-semibold leading-4 text-primary-foreground ring-2 ring-card"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}
