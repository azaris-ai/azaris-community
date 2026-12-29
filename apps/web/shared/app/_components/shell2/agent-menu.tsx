"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, ChevronRight, Cog, Folder, FolderPlus, Pencil, RotateCcw, Trash2 } from "lucide-react";

import { useAgentActions } from "@/app/_components/shell2/agent-actions";
import { useAppContext } from "@/app/_hooks/app-context";
import { MenuItem, MenuSeparator, MenuSurface, useContextMenu } from "@/app/_components/ui/menu";
import { isTransitionalStatus } from "@/lib/agent-status";
import type { Agent } from "@/lib/types";
import { openDeleteAgent } from "@/lib/windows";

// An agent's right-click menu, wherever the agent is drawn: the sidebar's
// rows, the faces and the chats column's "⋯". How a rename is typed is the
// host's: a row edits in place, a face asks in a small box beside it.

export interface AgentSectionsMenu {
  sections: { id: string; name: string }[];
  currentSectionId: string | null;
  onMove: (sectionId: string | null) => void;
  onMoveToNew: () => void;
}

/**
 * The menu for one agent: spread `props` on what is right-clicked (or call
 * `props.onContextMenu` from a "…" button), and render `element`. `openAt` is
 * for a press and hold.
 */
export function useAgentMenu(
  agent: Agent,
  sectionsMenu: AgentSectionsMenu | undefined,
  { onRename }: { onRename: () => void },
): {
  props: { onContextMenu: (e: React.MouseEvent) => void };
  openAt: (x: number, y: number) => void;
  element: ReactNode;
} {
  const router = useRouter();
  const { setActiveAgentId } = useAppContext();
  const { restart, canDelete } = useAgentActions(agent);
  const ctx = useContextMenu();
  // "Move to ▸" flyout: anchored on its own item, opened alongside the main
  // menu (rendered inside it, so outside-click handling treats it as one).
  const moveItemRef = useRef<HTMLDivElement>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  useEffect(() => {
    if (!ctx.open) setMoveOpen(false);
  }, [ctx.open]);

  const element = (
    <>
      {ctx.open && (
        <MenuSurface at={ctx.position} onClose={ctx.close} className="w-48">
          <MenuItem
            icon={<Pencil />}
            onSelect={() => {
              ctx.close();
              onRename();
            }}
          >
            Rename
          </MenuItem>
          {restart && (
            <MenuItem
              icon={<RotateCcw />}
              disabled={isTransitionalStatus(agent.status)}
              className="disabled:pointer-events-none disabled:opacity-50"
              onSelect={() => {
                ctx.close();
                restart();
              }}
            >
              Restart
            </MenuItem>
          )}
          {sectionsMenu && sectionsMenu.sections.length === 0 && (
            <MenuItem
              icon={<FolderPlus />}
              onSelect={() => {
                ctx.close();
                sectionsMenu.onMoveToNew();
              }}
            >
              Move to new section
            </MenuItem>
          )}
          {sectionsMenu && sectionsMenu.sections.length > 0 && (
            <div ref={moveItemRef}>
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={moveOpen}
                onClick={() => setMoveOpen((v) => !v)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") setMoveOpen(true);
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              >
                <span className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-3.5">
                  <Folder />
                </span>
                <span className="min-w-0 flex-1 truncate">Move to</span>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />
              </button>
              {moveOpen && (
                <MenuSurface
                  anchorRect={moveItemRef.current?.getBoundingClientRect()}
                  side="right"
                  onClose={() => setMoveOpen(false)}
                  aria-label="Move to"
                  className="w-44"
                >
                  {sectionsMenu.sections.map((s) => (
                    <MenuItem
                      key={s.id}
                      icon={
                        s.id === sectionsMenu.currentSectionId ? <Check /> : <Folder />
                      }
                      onSelect={() => {
                        setMoveOpen(false);
                        ctx.close();
                        if (s.id !== sectionsMenu.currentSectionId) {
                          sectionsMenu.onMove(s.id);
                        }
                      }}
                    >
                      {s.name}
                    </MenuItem>
                  ))}
                  <MenuItem
                    icon={sectionsMenu.currentSectionId === null ? <Check /> : <Folder />}
                    onSelect={() => {
                      setMoveOpen(false);
                      ctx.close();
                      if (sectionsMenu.currentSectionId !== null) {
                        sectionsMenu.onMove(null);
                      }
                    }}
                  >
                    No section
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    icon={<FolderPlus />}
                    onSelect={() => {
                      setMoveOpen(false);
                      ctx.close();
                      sectionsMenu.onMoveToNew();
                    }}
                  >
                    New section
                  </MenuItem>
                </MenuSurface>
              )}
            </div>
          )}
          <MenuItem
            icon={<Cog />}
            onSelect={() => {
              ctx.close();
              setActiveAgentId(agent.id);
              router.push("/app/settings/agent");
            }}
          >
            Agent settings
          </MenuItem>
          {canDelete && (
            <>
              <MenuSeparator />
              <MenuItem
                icon={<Trash2 />}
                destructive
                onSelect={() => {
                  ctx.close();
                  openDeleteAgent(agent.id);
                }}
              >
                Delete agent…
              </MenuItem>
            </>
          )}
        </MenuSurface>
      )}
    </>
  );

  return { props: ctx.props, openAt: ctx.openAt, element };
}
