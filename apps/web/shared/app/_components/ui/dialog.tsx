"use client";

import * as React from "react";
import { X } from "lucide-react";

import { isFeatureEnabled } from "@/lib/features";
import { cn } from "@/lib/utils";
import { Overlay } from "./overlay-host";

type DialogContextValue = {
  open: boolean;
  setOpen: (next: boolean) => void;
};

const DialogContext = React.createContext<DialogContextValue | null>(null);

function useDialogContext(): DialogContextValue {
  const ctx = React.useContext(DialogContext);
  if (!ctx) {
    throw new Error("Dialog subcomponents must be used inside a <Dialog>");
  }
  return ctx;
}

interface DialogProps {
  children: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (next: boolean) => void;
}

function Dialog({ children, open, defaultOpen, onOpenChange }: DialogProps) {
  const [internal, setInternal] = React.useState(defaultOpen ?? false);
  const controlled = open !== undefined;
  const value = controlled ? open : internal;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!controlled) setInternal(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );
  const ctx = React.useMemo<DialogContextValue>(
    () => ({ open: value, setOpen }),
    [value, setOpen],
  );
  return (
    <DialogContext.Provider value={ctx}>{children}</DialogContext.Provider>
  );
}

function DialogTrigger({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const { setOpen } = useDialogContext();
  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className={className}
    >
      {children}
    </button>
  );
}

function DialogContent({
  className,
  children,
  animated = true,
  "aria-labelledby": labelledBy,
  "aria-describedby": describedBy,
}: {
  className?: string;
  children: React.ReactNode;
  /** The ids of its title and its words: what a screen reader says as it opens. */
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /**
   * The entrance animation's fill-mode keeps a transform on the content box,
   * which makes it the containing block for `position: fixed` descendants —
   * a dialog that hosts ANOTHER dialog (the Plugins modal's provider cards)
   * must opt out or the nested overlay centers in, and clips against, this
   * box instead of the viewport.
   */
  animated?: boolean;
}) {
  const { open, setOpen } = useDialogContext();
  const box = React.useRef<HTMLDivElement>(null);
  useEscapeToClose(open, box, setOpen);
  useDialogFocus(open, box);
  if (!open) return null;
  return (
    <Overlay>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
        <div
          className="absolute inset-0 bg-black/60 animate-fade-in"
          aria-hidden
          onClick={() => setOpen(false)}
        />
        <div
          ref={box}
          role="dialog"
          aria-modal="true"
          aria-labelledby={labelledBy}
          aria-describedby={describedBy}
          tabIndex={-1}
          // text-foreground: the dialog renders where its host mounts it, not
          // in a portal, so without its own colour it inherits the host's.
          // max-h + overflow: a tall dialog scrolls inside the screen on a
          // phone instead of pushing its buttons off it. The overlay's p-4 is
          // the 2rem. A caller's own max-h / overflow still wins.
          className={cn(
            "relative z-10 max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-2xl border border-border bg-card p-5 text-foreground shadow-xl outline-none",
            animated && "animate-fade-in-up",
            className,
          )}
        >
          {children}
        </div>
      </div>
    </Overlay>
  );
}

// Escape closes the dialog on top, and only that one. Dialogs nest (the
// Plugins modal hosts a provider card's own), and a nested dialog renders
// inside its host's content, so the LAST [role=dialog] in the document is
// the one on top: each open dialog answers Escape only when that is its
// own box. No bookkeeping of its own, so nothing to get out of order: a
// stack pushed from effects does, because React runs a child's effects
// before its parent's. Hosts pass inline onOpenChange handlers, so setOpen
// changes each render and is read through a ref. A host whose onOpenChange
// ignores the request simply stays.
function useEscapeToClose(
  open: boolean,
  box: React.RefObject<HTMLDivElement | null>,
  setOpen: (next: boolean) => void,
) {
  const close = React.useRef(setOpen);
  close.current = setOpen;
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape inside an IME cancels the composition, not the dialog.
      if (event.isComposing || event.keyCode === 229) return;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (dialogs[dialogs.length - 1] !== box.current) return;
      event.preventDefault();
      close.current(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, box]);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])';

// Keyboard focus belongs to the dialog while it is up (with keyboard
// shortcuts on; lib/shortcuts.ts): it moves in when the dialog opens, unless
// something inside already took it (an autoFocus field), Tab and Shift+Tab
// go round inside the dialog on top, and closing hands focus back to where
// it was (the composer, after the ⌘K palette), unless something else has
// taken it since.
function useDialogFocus(
  open: boolean,
  box: React.RefObject<HTMLDivElement | null>,
) {
  React.useEffect(() => {
    if (!open || !isFeatureEnabled("keyboardShortcuts")) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (box.current && !box.current.contains(document.activeElement)) {
      box.current.focus({ preventScroll: true });
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const el = box.current;
      const dialogs = document.querySelectorAll('[role="dialog"]');
      if (!el || dialogs[dialogs.length - 1] !== el) return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (x) => x.getClientRects().length > 0,
      );
      const active = document.activeElement;
      const outside = !el.contains(active);
      if (items.length === 0) {
        event.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (outside || active === first || active === el)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (outside || active === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body)) {
        before.focus({ preventScroll: true });
      }
    };
  }, [open, box]);
}

// An X in the top-right corner. Desktop has the backdrop and Escape; a
// phone has neither a key nor, once a modal fills the screen, much backdrop
// to tap, so hosts show this there (className "md:hidden") and leave room
// for it beside the title.
function DialogCloseButton({ className }: { className?: string }) {
  const { setOpen } = useDialogContext();
  return (
    <button
      type="button"
      onClick={() => setOpen(false)}
      aria-label="Close"
      className={cn(
        "absolute right-3 top-3 z-10 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground",
        className,
      )}
    >
      <X className="size-4" />
    </button>
  );
}

function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex flex-col gap-1 mb-3", className)}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn(
        "text-base font-semibold leading-none tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)} {...props} />
  );
}

function DialogFooter({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("flex items-center justify-end gap-2 mt-4", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogCloseButton,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
};
