"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

// The Documents tab's modal: the New folder and Delete prompts, the
// previews, and the chat's file preview. Its own module so the chat can
// open a preview without loading the whole Finder.

const iconButton =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset";

export function FinderDialog({
  open,
  title,
  onClose,
  children,
  className,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog?.open) dialog?.showModal();
    else if (!open && dialog?.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={cn(
        "fixed inset-0 m-auto w-[calc(100%_-_2rem)] max-w-sm max-h-[85vh] overflow-y-auto rounded-xl border border-border bg-card p-5 text-foreground shadow-xl backdrop:bg-black/60",
        className,
      )}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <h3
          id={titleId}
          className="min-w-0 break-words text-base font-semibold"
        >
          {title}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
          className={cn(iconButton, "-mr-1 -mt-1 text-muted-foreground")}
        >
          <X className="size-4" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
