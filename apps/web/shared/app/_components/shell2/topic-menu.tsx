"use client";

import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from "lucide-react";

import { MenuItem, MenuSeparator, MenuSurface, useContextMenu } from "@/app/_components/ui/menu";
import type { ChatSessionSummary } from "@/lib/types";

// A conversation's right-click menu: rename, pin, archive, delete. An archived
// conversation's is Unarchive and Delete alone.
export function TopicMenu({
  ctx,
  session,
  onStartRename,
  onTogglePin,
  onDelete,
  onArchive,
  onUnarchive,
}: {
  ctx: ReturnType<typeof useContextMenu>;
  session: ChatSessionSummary;
  onStartRename: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
  onArchive?: () => void;
  /** Given for an archived conversation: the menu is Unarchive and Delete. */
  onUnarchive?: () => void;
}) {
  if (!ctx.open) return null;
  const pick = (action: () => void) => () => {
    ctx.close();
    action();
  };

  return (
    <MenuSurface at={ctx.position} onClose={ctx.close} className="w-44">
      {onUnarchive ? (
        <>
          <MenuItem icon={<ArchiveRestore />} onSelect={pick(onUnarchive)}>
            Unarchive
          </MenuItem>
          <MenuSeparator />
        </>
      ) : (
        <>
          <MenuItem icon={<Pencil />} onSelect={pick(onStartRename)}>
            Rename
          </MenuItem>
          <MenuItem icon={session.pinned ? <PinOff /> : <Pin />} onSelect={pick(onTogglePin)}>
            {session.pinned ? "Unpin" : "Pin"}
          </MenuItem>
          <MenuSeparator />
          {onArchive && (
            <MenuItem icon={<Archive />} onSelect={pick(onArchive)}>
              Archive
            </MenuItem>
          )}
        </>
      )}
      <MenuItem icon={<Trash2 />} destructive onSelect={pick(onDelete)}>
        Delete
      </MenuItem>
    </MenuSurface>
  );
}
