"use client";

import { useState } from "react";
import Link from "next/link";
import { Brain, CalendarClock, FileText, FolderTree, Globe, Inbox, MessageCircle, Puzzle, Settings } from "lucide-react";

import { useCardConnected } from "@/lib/integrations-cache";
import { panelLabel, type PanelName } from "@/lib/app-links";
import type { ReplyAction } from "@/lib/reply-actions";
import { tileLogo, tileName } from "@/lib/tile-logo";

const PANEL_ICONS: Record<PanelName, typeof Globe> = {
  browser: Globe,
  integrations: Puzzle,
  channels: MessageCircle,
  review: Inbox,
  documents: FileText,
  routine: CalendarClock,
  memories: Brain,
  files: FolderTree,
  settings: Settings,
};

// A card's button wears the service's own logo, as its tile does; a card
// without one, a logo that fails to load, and every panel show the panel's
// icon.
function ActionMark({ panel, card }: { panel: PanelName; card?: string }) {
  const [failed, setFailed] = useState(false);
  const logo = card ? tileLogo(card) : undefined;
  if (logo && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={logo}
        alt=""
        aria-hidden="true"
        data-card-logo={card}
        className="h-4 w-4 rounded-[3px] object-contain"
        onError={() => setFailed(true)}
      />
    );
  }
  const Icon = PANEL_ICONS[panel];
  return <Icon className="h-3.5 w-3.5" aria-hidden="true" />;
}

function ActionButton({ action, agentId }: { action: ReplyAction; agentId?: string }) {
  const connected = useCardConnected(agentId, action.card);
  const label = action.card
    ? `${connected ? "Open" : "Connect"} ${tileName(action.card)}`
    : panelLabel(action.panel);
  return (
    <Link
      href={action.href}
      prefetch={false}
      scroll={false}
      data-panel={action.panel}
      className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-[13px] font-medium text-primary transition-colors hover:bg-primary/15"
    >
      <ActionMark panel={action.panel} card={action.card} />
      {label}
    </Link>
  );
}

/** The row under a settled reply: one button per place its links point
 * (lib/reply-actions.ts), opening it in place. */
export function ReplyActions({ actions, agentId }: { actions: ReplyAction[]; agentId?: string }) {
  if (actions.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Actions">
      {actions.map((a) => (
        <ActionButton key={a.key} action={a} agentId={agentId} />
      ))}
    </div>
  );
}
