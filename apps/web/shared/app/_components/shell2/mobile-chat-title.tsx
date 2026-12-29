"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Pencil,
  Pin,
  PinOff,
  Settings,
  Trash2,
} from "lucide-react";

import { useConversationControls } from "@/app/_components/shell2/conversation-controls";
import { sessionLabel, useChatSessions, useSession } from "@/app/_hooks/use-chat-sessions";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import { Menu, MenuItem, MenuSeparator } from "@/app/_components/ui/menu";
import type { Agent } from "@/lib/types";

// The phone chat's title: the open conversation's name over the agent's. It
// opens the conversation's menu. A new conversation has nothing to rename, pin
// or delete until its first message, so it only offers the agent's settings.
export function MobileChatTitle({
  agent,
  onDeleted,
}: {
  agent: Agent;
  /** The open conversation was deleted or archived: the phone goes back to
   * the list. */
  onDeleted: () => void;
}) {
  const router = useRouter();
  const { renameSession, togglePin, deleteSession, archiveSession, unarchiveSession } = useChatSessions(agent.id);
  const controls = useConversationControls(agent.id);
  const session = useSession(agent.id, controls.activeKey);
  const open = session && !session.archived ? session : null;
  const archived = session?.archived ? session : null;
  const title = session ? sessionLabel(session) : "New chat";
  // The Updates conversation keeps its name and its place: the next routine
  // would only make it again.
  const kept = session?.kind === "updates";

  const anchor = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState("");
  const [deleting, setDeleting] = useState(false);

  const saveRename = () => {
    const next = draft.trim();
    setRenaming(false);
    if (open && next && next !== sessionLabel(open)) void renameSession(open, next);
  };
  const confirmDelete = () => {
    setDeleting(false);
    if (!session) return;
    // The chat moves to a fresh conversation, so it never reopens this one.
    controls.remove(session.session_key);
    void deleteSession(session);
    onDeleted();
  };

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setMenuOpen(true)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-label={`${title}, conversation options`}
        className="flex min-w-0 flex-col items-start rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-muted/50"
      >
        <span className="flex min-w-0 max-w-full items-center gap-1">
          <span className="truncate text-[14px] font-semibold text-foreground">{title}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
        </span>
        <span className="max-w-full truncate text-[11.5px] leading-tight text-muted-foreground">
          {agent.name}
        </span>
      </button>

      <Menu open={menuOpen} onOpenChange={setMenuOpen} anchorRef={anchor} side="bottom" align="start" className="w-48">
        {open && !kept && (
          <MenuItem
            icon={<Pencil />}
            onSelect={() => {
              setMenuOpen(false);
              setDraft(sessionLabel(open));
              setRenaming(true);
            }}
          >
            Rename
          </MenuItem>
        )}
        {archived && (
          <MenuItem
            icon={<ArchiveRestore />}
            onSelect={() => {
              setMenuOpen(false);
              void unarchiveSession(archived);
            }}
          >
            Unarchive
          </MenuItem>
        )}
        {open && (
          <MenuItem
            icon={open.pinned ? <PinOff /> : <Pin />}
            onSelect={() => {
              setMenuOpen(false);
              void togglePin(open);
            }}
          >
            {open.pinned ? "Unpin" : "Pin"}
          </MenuItem>
        )}
        <MenuItem
          icon={<Settings />}
          onSelect={() => {
            setMenuOpen(false);
            router.push("/app/settings/agent");
          }}
        >
          Agent settings
        </MenuItem>
        {session && !kept && (
          <>
            <MenuSeparator />
            {open && (
              <MenuItem
                icon={<Archive />}
                onSelect={() => {
                  setMenuOpen(false);
                  controls.remove(open.session_key);
                  void archiveSession(open);
                  onDeleted();
                }}
              >
                Archive
              </MenuItem>
            )}
            <MenuItem
              icon={<Trash2 />}
              destructive
              onSelect={() => {
                setMenuOpen(false);
                setDeleting(true);
              }}
            >
              Delete
            </MenuItem>
          </>
        )}
      </Menu>

      <Dialog open={renaming} onOpenChange={setRenaming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveRename();
            }}
          >
            <input
              autoFocus
              value={draft}
              maxLength={200}
              aria-label="Conversation name"
              onChange={(e) => setDraft(e.target.value)}
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-[16px] text-foreground outline-none transition-colors focus:border-primary/60"
            />
            <DialogFooter className="mt-4">
              <button
                type="button"
                onClick={() => setRenaming(false)}
                className="inline-flex h-9 items-center rounded-lg border border-border bg-input/30 px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!draft.trim()}
                className="inline-flex h-9 items-center rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                Save
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete &ldquo;{title}&rdquo;?</DialogTitle>
            <DialogDescription>Its messages are removed for good.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setDeleting(false)}
              className="inline-flex h-9 items-center rounded-lg border border-border bg-input/30 px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmDelete}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-red-500/90 px-3 text-[13px] font-medium text-white transition-colors hover:bg-red-500"
            >
              <Trash2 className="size-3.5" />
              Delete
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
