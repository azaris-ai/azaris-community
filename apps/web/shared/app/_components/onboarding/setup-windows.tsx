"use client";

import { type ReactNode, useState } from "react";

import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import { IntegrationsContent } from "@/app/app/integrations/integrations-content";
import { ChannelPreview } from "./channel-preview";
import { SetupFoot } from "./step-chrome";

// The last steps of the first setup stand over the app, once the agent is up:
// where to text it, and what it may use. Everything here stays one click away
// afterwards, so each can be skipped.

export interface SetupWindowProps {
  agent: { id?: string; name: string; color?: string; emoji?: string; avatar_key?: string };
  /** Which step this is, of how many, for the dots. */
  step?: number;
  steps?: number;
  onNext: () => void;
  /** Closed another way. The setup goes on just the same. */
  onDismiss?: () => void;
  /** Something here is connected. It turns "Skip" into the next step. */
  connected: boolean;
  onConnected?: (connected: boolean) => void;
  /** A search typed in the other window that belongs here. */
  initialQuery?: string;
  onOtherKind?: (query: string) => void;
  /** Nothing follows. */
  last?: boolean;
  /** Beside the button. */
  aside?: ReactNode;
}

// The phone apps first, with where each one is instead of its category.
const CHANNEL_ORDER = [{ ids: ["imessage", "whatsapp_channel", "whatsapp_cloud", "telegram", "slack", "discord", "teams", "buzz"] }];
const CHANNEL_LINES: Record<string, string> = {
  imessage: "From your iPhone",
  whatsapp_channel: "From your phone",
  whatsapp_cloud: "For your customers",
  telegram: "From your phone",
  slack: "In your workspace",
  teams: "At work",
  discord: "In your server",
  buzz: "Private chat",
};

/** Where to text the agent. */
export function ChannelsWindow({ agent, onNext, onDismiss = onNext, connected, onConnected, initialQuery, onOtherKind, ...foot }: SetupWindowProps) {
  const [hovered, setHovered] = useState<string>();
  return (
    // No entrance animation: an app's own card opens inside this window and
    // has to reach past its edges.
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent animated={false} className="flex max-h-[85vh] w-full max-w-5xl flex-col overflow-y-auto">
        <DialogCloseButton className="md:hidden" />
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 md:grid-cols-[296px_minmax(0,1fr)] md:gap-8">
          {/* The window ends across the phone, so a short list of apps
              doesn't leave a hole beside a whole one. */}
          <div className="-mb-5 hidden h-[470px] overflow-hidden md:flex md:items-start md:justify-center md:pt-3">
            <ChannelPreview agent={agent} app={hovered} />
          </div>
          <div className="flex min-h-0 min-w-0 flex-col md:pt-2">
            <DialogHeader className="pr-8 md:pr-0">
              <DialogTitle className="text-xl font-semibold tracking-tight">Where do you want to text {agent.name}?</DialogTitle>
              <DialogDescription>Pick the app you’re in all day. {agent.name} answers there like anyone else would.</DialogDescription>
            </DialogHeader>
            <div className="mt-5">
              <IntegrationsContent
                routeMode={false}
                kinds="channels"
                minimal
                hideSearch
                groups={CHANNEL_ORDER}
                tileLines={CHANNEL_LINES}
                tileColumns="grid-cols-2 gap-3"
                onTileHover={(tile) => tile && setHovered(tile.id)}
                onConnected={onConnected}
                initialQuery={initialQuery}
                onOtherKind={onOtherKind}
              />
            </div>
            {/* On a small screen the tiles can be taller than the window, so
                the way on stays in sight there. */}
            <SetupFoot
              {...foot}
              connected={connected}
              onNext={onNext}
              className="sticky -bottom-5 -mx-5 -mb-5 mt-auto border-t border-border/50 bg-card px-5 pb-5 pt-4 md:static md:mx-0 md:mb-0 md:border-0 md:bg-transparent md:px-0 md:pb-1 md:pt-6"
            />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** What most people start with. The rest is behind "Browse all" and the search. */
export const FIRST_TOOLS = [
  "google_workspace", "m365", "email", "quickbooks", "hubspot", "gohighlevel", "shopify", "calendly", "salesforce", "notion", "dropbox", "trello",
];
const TOOL_LINES: Record<string, string> = {
  google_workspace: "Gmail, Calendar",
  m365: "Outlook, files",
  email: "Any other mailbox",
  quickbooks: "Invoices and books",
  hubspot: "Deals and contacts",
  gohighlevel: "Leads, follow-ups",
  shopify: "Orders and stock",
  calendly: "Bookings",
  salesforce: "Pipeline",
  notion: "Notes and docs",
  dropbox: "Files",
  trello: "Boards and cards",
};

/** What the agent may use. */
export function ToolsWindow({ agent, onNext, onDismiss = onNext, connected, onConnected, initialQuery, onOtherKind, ...foot }: SetupWindowProps) {
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent animated={false} className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-y-auto">
        <DialogCloseButton className="md:hidden" />
        <DialogHeader className="pr-8 md:pr-0">
          <DialogTitle className="text-xl font-semibold tracking-tight">What should {agent.name} work with?</DialogTitle>
          <DialogDescription>Start with your email and calendar. Connect an app once and all your agents can use it.</DialogDescription>
        </DialogHeader>
        <IntegrationsContent
          routeMode={false}
          kinds="integrations"
          minimal
          first={FIRST_TOOLS}
          tileLines={TOOL_LINES}
          tileColumns="grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
          onConnected={onConnected}
          initialQuery={initialQuery}
          onOtherKind={onOtherKind}
        />
        <SetupFoot {...foot} connected={connected} onNext={onNext} className="mt-4 border-t border-border/50 pt-4" />
      </DialogContent>
    </Dialog>
  );
}
