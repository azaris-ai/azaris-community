"use client";

import * as React from "react";

import { cn } from "@/lib/utils";

type SheetContextValue = {
  open: boolean;
  setOpen: (next: boolean) => void;
};

const SheetContext = React.createContext<SheetContextValue | null>(null);

function useSheetContext(): SheetContextValue {
  const ctx = React.useContext(SheetContext);
  if (!ctx) {
    throw new Error("Sheet subcomponents must be used inside a <Sheet>");
  }
  return ctx;
}

interface SheetProps {
  children: React.ReactNode;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (next: boolean) => void;
}

function Sheet({ children, open, defaultOpen, onOpenChange }: SheetProps) {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen ?? false);
  const isControlled = open !== undefined;
  const value = isControlled ? open : internalOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const ctx = React.useMemo<SheetContextValue>(
    () => ({ open: value, setOpen }),
    [value, setOpen],
  );

  return <SheetContext.Provider value={ctx}>{children}</SheetContext.Provider>;
}

interface SheetTriggerProps {
  children: React.ReactNode;
  asChild?: boolean;
  className?: string;
}

function SheetTrigger({ children, className }: SheetTriggerProps) {
  const { setOpen } = useSheetContext();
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

interface SheetContentProps {
  side?: "left" | "right" | "top" | "bottom";
  className?: string;
  children: React.ReactNode;
  showCloseButton?: boolean;
}

function SheetContent({
  side = "right",
  className,
  children,
}: SheetContentProps) {
  const { open, setOpen } = useSheetContext();
  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, setOpen]);
  if (!open) return null;
  const sideClasses: Record<NonNullable<SheetContentProps["side"]>, string> = {
    left: "inset-y-0 left-0 h-full w-72",
    right: "inset-y-0 right-0 h-full w-72",
    top: "inset-x-0 top-0 w-full",
    bottom: "inset-x-0 bottom-0 w-full",
  };
  return (
    <div className="fixed inset-0 z-50">
      <div
        className="absolute inset-0 bg-black/60 animate-fade-in"
        onClick={() => setOpen(false)}
        aria-hidden
      />
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          "absolute bg-card border border-border shadow-xl animate-fade-in-up",
          sideClasses[side],
          className,
        )}
      >
        {children}
      </div>
    </div>
  );
}

function SheetTitle({
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h2
      className={cn(
        "text-sm font-semibold leading-none tracking-tight",
        className,
      )}
      {...props}
    />
  );
}

function SheetDescription({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn("text-sm text-muted-foreground", className)} {...props} />
  );
}

export { Sheet, SheetTrigger, SheetContent, SheetTitle, SheetDescription };
