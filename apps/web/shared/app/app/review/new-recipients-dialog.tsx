"use client";

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/app/_components/ui/dialog";
import { newRecipientsConfirmText } from "@/lib/review";

// The second, deliberate confirm before a send to an address the thread
// doesn't have. Cancel holds the focus, so the Enter or S that opened it
// can't also send; the hotkeys stand down while a dialog is open.
export function NewRecipientsDialog({
  addresses,
  busy,
  onCancel,
  onSend,
}: {
  addresses: string[] | null;
  busy: boolean;
  onCancel: () => void;
  onSend: () => void;
}) {
  const text = newRecipientsConfirmText(addresses ?? []);
  return (
    <Dialog open={addresses !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{text.title}</DialogTitle>
          <DialogDescription>{text.body}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="inline-flex h-9 items-center rounded-lg border border-border bg-input/30 px-3.5 text-[13px] font-medium text-foreground hover:bg-muted/40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onSend}
            className="inline-flex h-9 items-center rounded-lg bg-amber-500 px-3.5 text-[13px] font-semibold text-black hover:bg-amber-400 disabled:opacity-60"
          >
            Send anyway
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
