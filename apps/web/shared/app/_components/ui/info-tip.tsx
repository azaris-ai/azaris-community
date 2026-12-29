"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Info } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A small "what is this?" affordance: an info glyph that reveals a short
 * explanation on hover, focus, or tap. Built here rather than pulled in
 * because the app has no popover layer and this needs none — the bubble is
 * absolutely positioned under its trigger and closes on Escape or a click
 * anywhere else. Screen readers get the text through aria-describedby.
 */
export function InfoTip({
  label,
  children,
  align = "start",
  className,
}: {
  /** Accessible name for the trigger, e.g. "About the notebook". */
  label: string;
  children: React.ReactNode;
  align?: "start" | "center" | "end";
  className?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onPointer(e: PointerEvent) {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <span
      ref={rootRef}
      className={cn("relative inline-flex", className)}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        // Open, never toggle: a tap delivers mouseenter (open) and then
        // click, so toggling here shut the tip the instant a phone opened it.
        // It closes on leave, blur, Escape or a tap elsewhere.
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground/60 transition-colors hover:text-foreground focus-visible:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      >
        <Info className="size-3.5" />
      </button>
      {open && (
        <span
          id={id}
          role="tooltip"
          className={cn(
            "absolute top-full z-30 mt-2 w-72 whitespace-normal rounded-lg border border-border bg-popover px-3.5 py-3 text-[12.5px] leading-relaxed text-foreground shadow-xl",
            align === "end" ? "right-0" : align === "center" ? "left-1/2 -translate-x-1/2" : "left-0",
          )}
        >
          {children}
        </span>
      )}
    </span>
  );
}
