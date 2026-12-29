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
import {
  INTEGRATIONS_BLURB,
  IntegrationsContent,
} from "@/app/app/integrations/integrations-content";

import { workspaceModalHref } from "./workspace-modal-link";

// "Integrations": the apps every agent can use, in a modal that opens from
// anywhere. Messaging apps are deliberately not here. They belong to one agent and
// live in Ways to talk.
export function PluginsModal({
  open,
  onOpenChange,
  initialQuery,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Start the search with this (a search typed into Ways to talk). */
  initialQuery?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // "imessage" typed here belongs in Ways to talk: hand it over, searching.
  function openWaysToTalk(find: string) {
    onOpenChange(false);
    router.push(workspaceModalHref(pathname, "talk", find), { scroll: false });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* animated={false}: the entrance animation's transform would become
          the containing block for the provider detail Dialog nested inside
          (its fixed overlay would center in — and clip against — this modal
          instead of the viewport). */}
      <DialogContent
        animated={false}
        /* A fixed height, not a maximum: the grid must not shrink when a
           search matches a handful of tiles. A flex
           column so the content's results scroll between a pinned search
           and request card; the dialog itself only scrolls on a screen too
           short for even those. */
        className="flex h-[85vh] w-full max-w-4xl flex-col overflow-y-auto"
      >
        <DialogCloseButton className="md:hidden" />
        <DialogHeader className="pr-8 md:pr-0">
          <DialogTitle>Integrations</DialogTitle>
          <DialogDescription>{INTEGRATIONS_BLURB}</DialogDescription>
        </DialogHeader>
        <IntegrationsContent
          routeMode={false}
          kinds="integrations"
          initialQuery={initialQuery}
          onOtherKind={openWaysToTalk}
        />
      </DialogContent>
    </Dialog>
  );
}
