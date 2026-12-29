"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, ChevronDown, ChevronRight, FolderPlus, Pencil, Plus, Trash2 } from "lucide-react";

import { useOpenAgent } from "@/app/_components/shell2/conversation-controls";
import { AgentLimitBadge } from "@/app/_components/shell2/frame-extras";
import { SidebarFooter } from "@/app/_components/shell2/sidebar-footer";
import { useSidebarSections, type SidebarSection } from "@/app/_components/shell2/use-sidebar-sections";
import { useAppContext } from "@/app/_hooks/app-context";
import {
  MenuItem,
  MenuSeparator,
  MenuSurface,
  useContextMenu,
  useLongPress,
} from "@/app/_components/ui/menu";
import { mainAgentId } from "@/lib/main-agent";
import { useSidebarLayout } from "@/lib/sidebar-layout";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { openNewAgent } from "@/lib/windows";
import { TreeAgent, useExpandedAgents } from "./agent-conversations";
import { groupBySection, orderVisibleAgents } from "./agent-groups";
import { AgentRailSidebar, ChatColumn } from "./agent-rail-sidebar";
import { AgentListSkeleton, AgentRow } from "./agent-row";

// Where a dragged agent row would land: before another row (in that row's
// group), or at the end of a section when dropped on its header.
type AgentDropTarget =
  | { kind: "before-agent"; agentId: string }
  | { kind: "section-end"; sectionId: string };

/** The desktop sidebar, in the layout picked under Settings → Preferences: the
 * agents as a tree with each one's chats under it, every agent as a face beside
 * the open agent's chats, or two columns, the agents beside those chats. */
export function AgentListSidebar() {
  // Held here, so the views of the faces sidebar share one copy.
  const sectionsApi = useSidebarSections();
  const layout = useSidebarLayout();
  if (layout === "rail") return <FacesSidebar sectionsApi={sectionsApi} />;
  if (layout === "columns") return <ColumnsSidebar sectionsApi={sectionsApi} />;
  return <TreeSidebar sectionsApi={sectionsApi} />;
}

type SectionsApi = ReturnType<typeof useSidebarSections>;

/** Two columns: the agents, and beside them the open agent's chats, both always
 * in view. Picking an agent opens its latest chat. */
function ColumnsSidebar({ sectionsApi }: { sectionsApi: SectionsApi }) {
  const { agents, activeAgentId } = useAppContext();
  const openAgent = useOpenAgent();
  const open = agents.find((a) => a.id === activeAgentId);
  return (
    <div className="hidden shrink-0 md:flex">
      <TreeSidebar
        sectionsApi={sectionsApi}
        narrow
        onEnterAgent={(agent, fresh) => void openAgent(agent.id, { fresh })}
      />
      {open && (
        <aside className="flex w-[272px] shrink-0 border-r border-border bg-card">
          <ChatColumn key={open.id} agent={open} sectionsApi={sectionsApi} />
        </aside>
      )}
    </div>
  );
}

type FacesView = "list" | "rail";

/** How long a swap lasts: past the longest slide in the CSS (faces-chats-in).
 * The leaving view unmounts then. */
const FACES_SLIDE_MS = 520;

/** The faces sidebar's two views: the full list, which only shows while there is
 * no agent to open, and the open agent's faces and chats. A swap slides: the
 * leaving view stays on top while it slides away and the arriving one slides in
 * beneath it (the faces-* classes). */
function FacesSidebar({ sectionsApi }: { sectionsApi: SectionsApi }) {
  const { agents, activeAgentId } = useAppContext();
  const openAgent = useOpenAgent();
  // A swap removes the control that had focus; once the owner has swapped,
  // each view puts it on the open agent when it arrives.
  const [swapped, setSwapped] = useState(false);
  const open = agents.find((a) => a.id === activeAgentId);
  const view: FacesView = open ? "rail" : "list";

  // The view on screen and its agent, so a swap knows what is leaving. Only
  // a swap slides: a reload, or turning the setting on, just shows the view.
  const [shown, setShown] = useState<{ view: FacesView; agentId: string | null }>({
    view,
    agentId: open?.id ?? null,
  });
  const [leaving, setLeaving] = useState<{ view: FacesView; agentId: string | null } | null>(
    null,
  );
  if (shown.view !== view || (open && shown.agentId !== open.id)) {
    if (shown.view !== view) setLeaving(shown);
    setShown({ view, agentId: open?.id ?? null });
  }
  useEffect(() => {
    if (!leaving) return;
    const t = window.setTimeout(() => setLeaving(null), FACES_SLIDE_MS);
    return () => window.clearTimeout(t);
  }, [leaving]);

  const sliding = leaving !== null;
  const leavingAgent =
    leaving?.view === "rail" ? agents.find((a) => a.id === leaving.agentId) : undefined;
  const railAgent = open ?? leavingAgent;
  const slot = (current: boolean) =>
    current
      ? "relative z-10 flex w-80"
      : "pointer-events-none absolute inset-y-0 left-0 z-20 flex w-80";

  return (
    <div className="relative hidden w-80 shrink-0 overflow-hidden bg-card md:flex">
      {(view === "list" || leaving?.view === "list") && (
        <div
          key="list"
          className={slot(view === "list")}
          inert={view !== "list"}
          aria-hidden={view !== "list" || undefined}
        >
          <TreeSidebar
            sectionsApi={sectionsApi}
            focusActive={swapped}
            motion={view === "list" ? (sliding ? "in" : undefined) : "out"}
            onEnterAgent={(agent, fresh) => {
              setSwapped(true);
              // Swap once the agent is the open one, so the column never
              // shows the previous agent's chats while its list loads.
              void openAgent(agent.id, { fresh });
            }}
          />
        </div>
      )}
      {railAgent && (view === "rail" || leaving?.view === "rail") && (
        <div
          key="rail"
          className={slot(view === "rail")}
          inert={view !== "rail"}
          aria-hidden={view !== "rail" || undefined}
        >
          <AgentRailSidebar
            agent={railAgent}
            sectionsApi={sectionsApi}
            focusActive={swapped}
            motion={view === "rail" ? (sliding ? "in" : undefined) : "out"}
          />
        </div>
      )}
    </div>
  );
}

// The list of agents, in their sections: "Agents" and a "+" on top, the foot
// below. On its own it is a tree, where an open agent has its conversations
// under it. In the other layouts (`onEnterAgent`) an agent never unfolds, and
// opens its chats beside the list instead.
function TreeSidebar({
  sectionsApi,
  onEnterAgent,
  focusActive = false,
  motion,
  narrow = false,
}: {
  sectionsApi: SectionsApi;
  /** Opens an agent beside the list: its latest chat, or a new one. */
  onEnterAgent?: (agent: Agent, fresh?: boolean) => void;
  /** Back from the faces view: focus the open agent's row on arrival. */
  focusActive?: boolean;
  /** The faces sidebar's slide: arriving from the left, or leaving to it. */
  motion?: "in" | "out";
  /** The two-column sidebar's agent list, beside the chats. */
  narrow?: boolean;
}) {
  const { agents, activeAgentId, loading } = useAppContext();

  // The header's "+": a new agent or a new section.
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createRef = useRef<HTMLButtonElement>(null);

  // Agent sections: named collapsible groups managed from the row context
  // menu. A freshly created section drops straight into inline rename.
  const [editingSectionId, setEditingSectionId] = useState<string | null>(null);
  // Section drag-reorder: dragging a header, drop before another header (or
  // on the line above the agents in no section = the end). "end" is a
  // target of its own.
  const [dragSectionId, setDragSectionId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | "end" | null>(null);
  const finishDrag = (before: string | "end" | null) => {
    if (dragSectionId && before !== null) {
      sectionsApi.reorderSection(dragSectionId, before === "end" ? null : before);
    }
    setDragSectionId(null);
    setDropTarget(null);
  };
  // Agent drag-reorder: dragging a row, drop before another row (lands in
  // that row's group at that spot) or onto a section header (lands at that
  // section's end).
  const [dragAgentId, setDragAgentId] = useState<string | null>(null);
  const [agentDropTarget, setAgentDropTarget] = useState<AgentDropTarget | null>(
    null,
  );

  const visible = useMemo(
    () => orderVisibleAgents(agents, "", sectionsApi.order),
    [agents, sectionsApi.order],
  );

  // Assignments referencing deleted sections are treated as unassigned.
  const sectionIds = useMemo(
    () => new Set(sectionsApi.sections.map((s) => s.id)),
    [sectionsApi.sections],
  );
  const sectionOf = (agentId: string): string | null => {
    const id = sectionsApi.assignments[agentId];
    return id && sectionIds.has(id) ? id : null;
  };
  const grouped = useMemo(
    () => groupBySection(visible, sectionIds, sectionsApi.assignments),
    [visible, sectionsApi.assignments, sectionIds],
  );
  const loose = grouped.get(null) ?? [];

  const finishAgentDrag = (target: AgentDropTarget) => {
    const clear = () => {
      setDragAgentId(null);
      setAgentDropTarget(null);
    };
    if (!dragAgentId) return clear();
    if (target.kind === "before-agent" && target.agentId === dragAgentId) {
      return clear();
    }
    // The committed order is the rendered sequence with the move applied.
    // Order only matters within a group, so "end of a section" can mean the
    // global end when that section has no other members.
    const ids = visible.map((a) => a.id).filter((id) => id !== dragAgentId);
    let sectionId: string | null;
    let insertAt: number;
    if (target.kind === "before-agent") {
      sectionId = sectionOf(target.agentId);
      insertAt = ids.indexOf(target.agentId);
    } else {
      sectionId = target.sectionId;
      const members = (grouped.get(target.sectionId) ?? []).filter(
        (a) => a.id !== dragAgentId,
      );
      const last = members[members.length - 1];
      insertAt = last ? ids.indexOf(last.id) + 1 : ids.length;
    }
    if (insertAt < 0) return clear();
    ids.splice(insertAt, 0, dragAgentId);
    sectionsApi.applyAgentDrop(dragAgentId, sectionId, ids);
    clear();
  };

  const agentDragProps = (agent: Agent) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.setData("text/plain", agent.id);
      e.dataTransfer.effectAllowed = "move";
      setDragAgentId(agent.id);
    },
    onDragEnd: () => {
      setDragAgentId(null);
      setAgentDropTarget(null);
    },
    onDragOver: (e: React.DragEvent) => {
      if (!dragAgentId || dragAgentId === agent.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setAgentDropTarget({ kind: "before-agent", agentId: agent.id });
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      finishAgentDrag({ kind: "before-agent", agentId: agent.id });
    },
  });

  const agentRowDragState = (agent: Agent) => ({
    dragging: dragAgentId === agent.id,
    dropIndicator:
      agentDropTarget?.kind === "before-agent" &&
      agentDropTarget.agentId === agent.id,
    dragProps: agentDragProps(agent),
  });

  const sectionsMenuFor = (agent: Agent) => ({
    sections: sectionsApi.sections.map((s) => ({ id: s.id, name: s.name })),
    currentSectionId: sectionOf(agent.id),
    onMove: (sectionId: string | null) => sectionsApi.moveAgent(agent.id, sectionId),
    onMoveToNew: () => {
      const id = sectionsApi.createSectionFor(agent.id);
      setEditingSectionId(id);
    },
  });

  // "Main" is only worth saying once there are others.
  const mainBadgeId =
    agents.length > 1 ? mainAgentId(agents) : null;

  const faces = Boolean(onEnterAgent);
  // A list that never unfolds must not open lists in the tree's remembered
  // state either.
  const { expanded, toggle, expand } = useExpandedAgents(faces ? null : activeAgentId);
  const asideRef = useRef<HTMLElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!focusActive || focused.current || !activeAgentId) return;
    const row = asideRef.current?.querySelector<HTMLElement>(
      `[data-agent-id="${CSS.escape(activeAgentId)}"] button`,
    );
    if (row) {
      focused.current = true;
      row.focus();
    }
  }, [focusActive, activeAgentId]);
  const renderAgent = (agent: Agent) =>
    onEnterAgent ? (
      <AgentRow
        key={agent.id}
        agent={agent}
        active={agent.id === activeAgentId}
        showMainBadge={agent.id === mainBadgeId}
        sectionsMenu={sectionsMenuFor(agent)}
        variant="compact"
        roomy
        stacked={narrow}
        expandable={false}
        onActivate={() => onEnterAgent(agent)}
        onNewConversation={narrow ? undefined : () => onEnterAgent(agent, true)}
        {...agentRowDragState(agent)}
      />
    ) : (
      <TreeAgent
        key={agent.id}
        agent={agent}
        active={agent.id === activeAgentId}
        expanded={expanded.has(agent.id)}
        onToggle={toggle}
        onExpand={expand}
        showMainBadge={agent.id === mainBadgeId}
        sectionsMenu={sectionsMenuFor(agent)}
        {...agentRowDragState(agent)}
      />
    );

  return (
    <aside
      ref={asideRef}
      className={cn(
        "hidden shrink-0 flex-col border-r border-border bg-card md:flex",
        // One width in both views of the faces, so the chat beside them never
        // shifts.
        narrow ? "w-52" : faces ? "w-80" : "w-72",
        motion === "in" && "faces-list-in",
        motion === "out" && "faces-list-out",
      )}
    >
      {/* As tall as the chats column's header, so one line runs across both. */}
      <div className="flex h-14 shrink-0 items-center gap-1 border-b border-border pl-3.5 pr-1.5">
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold tracking-tight text-foreground">
          Agents
        </span>
        <button
          ref={createRef}
          type="button"
          onClick={() => setCreateMenuOpen((open) => !open)}
          aria-label="New agent or section"
          aria-haspopup="menu"
          aria-expanded={createMenuOpen}
          title="New agent or section"
          className={cn(
            "relative flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
            createMenuOpen ? "bg-foreground/[0.09] text-foreground" : "text-muted-foreground",
          )}
        >
          <Plus className="size-4" />
          <AgentLimitBadge />
        </button>
        {createMenuOpen && (
          <MenuSurface
            anchorRect={createRef.current?.getBoundingClientRect()}
            anchorEl={createRef.current}
            side="bottom"
            align="end"
            onClose={() => setCreateMenuOpen(false)}
            className="w-64"
            aria-label="Create"
          >
            <MenuItem
              icon={<Bot />}
              onSelect={() => {
                setCreateMenuOpen(false);
                openNewAgent();
              }}
            >
              <span className="block text-foreground">New agent</span>
              <span className="block text-[11.5px] font-normal text-muted-foreground/80">
                Its own chats, tools and memory
              </span>
            </MenuItem>
            <MenuItem
              icon={<FolderPlus />}
              onSelect={() => {
                setCreateMenuOpen(false);
                setEditingSectionId(sectionsApi.createSection());
              }}
            >
              <span className="block text-foreground">New section</span>
              <span className="block text-[11.5px] font-normal text-muted-foreground/80">
                Group agents, like a client or a team
              </span>
            </MenuItem>
          </MenuSurface>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 py-1">
        {/* With no sections at all: the flat list. */}
        {sectionsApi.sections.length === 0 && visible.map(renderAgent)}
        {sectionsApi.sections.map((section) => {
          const members = grouped.get(section.id) ?? [];
          return (
            <div key={section.id}>
              <SectionHeader
                section={section}
                editing={editingSectionId === section.id}
                onToggle={() => sectionsApi.toggleCollapsed(section.id)}
                onRename={(name) => {
                  sectionsApi.renameSection(section.id, name);
                  setEditingSectionId(null);
                }}
                onCancelRename={() => setEditingSectionId(null)}
                onStartRename={() => setEditingSectionId(section.id)}
                onDelete={() => sectionsApi.deleteSection(section.id)}
                dragging={dragSectionId === section.id}
                dropIndicator={dropTarget === section.id}
                dropInto={
                  agentDropTarget?.kind === "section-end" &&
                  agentDropTarget.sectionId === section.id
                }
                dragProps={{
                  draggable: true,
                  onDragStart: (e: React.DragEvent) => {
                    e.dataTransfer.setData("text/plain", section.id);
                    e.dataTransfer.effectAllowed = "move";
                    setDragSectionId(section.id);
                  },
                  onDragEnd: () => {
                    setDragSectionId(null);
                    setDropTarget(null);
                  },
                  onDragOver: (e: React.DragEvent) => {
                    // A dragged agent lands at this section's end; a
                    // dragged section drops before this header.
                    if (dragAgentId) {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      setAgentDropTarget({
                        kind: "section-end",
                        sectionId: section.id,
                      });
                      return;
                    }
                    if (!dragSectionId || dragSectionId === section.id) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setDropTarget(section.id);
                  },
                  onDrop: (e: React.DragEvent) => {
                    e.preventDefault();
                    if (dragAgentId) {
                      finishAgentDrag({
                        kind: "section-end",
                        sectionId: section.id,
                      });
                      return;
                    }
                    finishDrag(section.id);
                  },
                }}
              />
              {!section.collapsed && members.map(renderAgent)}
              {/* A section with nobody in it yet (made from the "+") says
                  how to fill it, and takes a dropped agent itself. */}
              {!section.collapsed && members.length === 0 && (
                <div
                  onDragOver={(e) => {
                    if (!dragAgentId) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    setAgentDropTarget({ kind: "section-end", sectionId: section.id });
                  }}
                  onDrop={(e) => {
                    if (!dragAgentId) return;
                    e.preventDefault();
                    finishAgentDrag({ kind: "section-end", sectionId: section.id });
                  }}
                  className="mx-1 mb-1 rounded-lg border border-dashed border-border px-2.5 py-2 text-[12px] text-muted-foreground/70"
                >
                  Drag agents here
                </div>
              )}
            </div>
          );
        })}
        {/* Agents in no section sit under the sections, below a line. The line
            takes drops: a dragged agent lands first under it, a dragged
            section after the last section. */}
        {sectionsApi.sections.length > 0 && loose.length > 0 && (
          <div>
            <div
              aria-hidden
              onDragOver={(e) => {
                if (dragAgentId) {
                  if (dragAgentId === loose[0].id) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  setAgentDropTarget({ kind: "before-agent", agentId: loose[0].id });
                  return;
                }
                if (!dragSectionId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setDropTarget("end");
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragAgentId) {
                  finishAgentDrag({ kind: "before-agent", agentId: loose[0].id });
                  return;
                }
                finishDrag("end");
              }}
              className="relative px-2.5 pb-2 pt-3"
            >
              <div className="h-px bg-border" />
              {dropTarget === "end" && (
                <div className="absolute inset-x-1 bottom-2 h-0.5 rounded bg-primary" />
              )}
            </div>
            {loose.map(renderAgent)}
          </div>
        )}
        {agents.length === 0 && loading && <AgentListSkeleton />}
        {agents.length === 0 && !loading && (
          <div className="px-2.5 py-4 text-[12px] text-muted-foreground/60">
            No agents yet. Create one with the + above.
          </div>
        )}
      </div>

      <SidebarFooter />

    </aside>
  );
}

// A section's header: click folds or unfolds it, and a right-click or a press
// and hold offers rename and delete. A new section starts out being renamed.
function SectionHeader({
  section,
  editing,
  onToggle,
  onRename,
  onCancelRename,
  onStartRename,
  onDelete,
  dragging = false,
  dropIndicator = false,
  dropInto = false,
  dragProps,
}: {
  section: SidebarSection;
  editing: boolean;
  onToggle: () => void;
  onRename: (name: string) => void;
  onCancelRename: () => void;
  onStartRename: () => void;
  onDelete: () => void;
  /** This header is the one being dragged (dims it). */
  dragging?: boolean;
  /** A dragged section would drop BEFORE this one (top indicator line). */
  dropIndicator?: boolean;
  /** A dragged agent would land IN this section (fills the header). */
  dropInto?: boolean;
  /** draggable + drag handlers, spread on the header root. */
  dragProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
}) {
  const ctx = useContextMenu();
  const press = useLongPress(ctx.openAt);
  // The tap that ends a hold opened the menu; it must not also fold.
  const toggle = () => {
    if (press.held.current) {
      press.held.current = false;
      return;
    }
    onToggle();
  };
  const [draft, setDraft] = useState(section.name);

  if (editing) {
    return (
      <div className="px-2.5 pb-1 pt-3">
        <input
          autoFocus
          value={draft}
          maxLength={60}
          aria-label="Section name"
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => onRename(draft)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onRename(draft);
            if (e.key === "Escape") onCancelRename();
          }}
          className="w-full rounded-md border border-ring/50 bg-input/50 px-1.5 py-0.5 text-[12px] font-medium text-foreground outline-none"
        />
      </div>
    );
  }

  return (
    <div
      {...ctx.props}
      {...press.handlers}
      {...dragProps}
      className={cn("relative select-none [-webkit-touch-callout:none]", dragging && "opacity-40")}
    >
      {dropIndicator && (
        <div className="absolute inset-x-1 top-1 h-0.5 rounded bg-primary" />
      )}
      <div className="group relative mt-3">
        <button
          type="button"
          onClick={toggle}
          className={cn(
            "flex w-full cursor-grab items-center gap-1 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-foreground/[0.04] active:cursor-grabbing",
            dropInto && "bg-primary/10",
          )}
        >
          <span className="min-w-0 truncate text-[13px] font-medium text-muted-foreground transition-colors group-hover:text-foreground">
            {section.name}
          </span>
          <SectionChevron collapsed={section.collapsed} />
        </button>
      </div>
      {ctx.open && (
        <MenuSurface at={ctx.position} onClose={ctx.close} className="w-44">
          <MenuItem
            icon={<Pencil />}
            onSelect={() => {
              ctx.close();
              setDraft(section.name);
              onStartRename();
            }}
          >
            Rename section
          </MenuItem>
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 />}
            destructive
            onSelect={() => {
              ctx.close();
              onDelete();
            }}
          >
            Delete section
          </MenuItem>
        </MenuSurface>
      )}
    </div>
  );
}

/** A section's chevron, right after its name: always shown while the
 * section is folded, on hover while it is open. */
function SectionChevron({ collapsed }: { collapsed?: boolean }) {
  return collapsed ? (
    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
  ) : (
    <ChevronDown className="hidden size-3.5 shrink-0 text-muted-foreground/70 group-hover:block" />
  );
}
