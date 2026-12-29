"use client";

import { usePathname, useRouter } from "next/navigation";

import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import { useCurrentAgent } from "@/app/_hooks/app-context";
import { IntegrationsContent } from "@/app/app/integrations/integrations-content";

import { workspaceModalHref } from "./workspace-modal-link";

// "Ways to talk" from the agent header: the messaging apps for the SELECTED
// agent, unlike Integrations, which all agents share. A question for a title, as
// a customer who just made an agent doesn't know what a channel is. A search that
// belongs in Integrations points there.
export function ChannelsModal({
  open,
  onOpenChange,
  description,
  initialQuery,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Optional framing line — e.g. the post-create prompt. */
  description?: string;
  /** Start the search with this (a search typed into Integrations). Unused
   * while the grid is too short to have a search box. */
  initialQuery?: string;
}) {
  const { agent } = useCurrentAgent();
  const name = agent?.name ?? "your agent";
  const router = useRouter();
  const pathname = usePathname();

  // The workspace shell's URL marker (workspace-modal-link.ts), so this
  // works from every host of this modal.
  function openIntegrations(find?: string) {
    onOpenChange(false);
    router.push(workspaceModalHref(pathname, "plugins", find), { scroll: false });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* animated={false}: same nested-dialog containing-block issue as the
          Plugins modal — the provider detail Dialog must escape to the
          viewport. */}
      <DialogContent
        animated={false}
        className="flex max-h-[85vh] w-full max-w-4xl flex-col overflow-y-auto"
      >
        <DialogCloseButton className="md:hidden" />
        <DialogHeader className="pr-8 md:pr-0">
          {/* On a phone, its name in the phone menu: the question wraps to
              three lines above the tiles there. */}
          <DialogTitle>
            <span className="md:hidden">Ways to talk</span>
            <span className="hidden md:inline">How do you want to talk to {name}?</span>
          </DialogTitle>
          <DialogDescription>
            {description ?? `Pick the apps you'll text ${name} from.`}
          </DialogDescription>
        </DialogHeader>
        <IntegrationsContent
          routeMode={false}
          kinds="channels"
          initialQuery={initialQuery}
          onOtherKind={openIntegrations}
        />
      </DialogContent>
    </Dialog>
  );
}
