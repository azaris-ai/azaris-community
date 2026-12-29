"use client";

import { useEffect } from "react";

// Keyboard triage for the Review tab: J/K
// move, Enter or S sends, R jumps to the revise line, D is Don't send, E
// jumps to the draft. One listener on the page; it steps aside for typing,
// menus and dialogs the way the Speak surface's shortcuts do.

export interface ReviewHotkeys {
  enabled: boolean;
  onNext: () => void;
  onPrev: () => void;
  onSend: () => void;
  onRevise: () => void;
  onSkip: () => void;
  onEdit: () => void;
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function useReviewHotkeys(keys: ReviewHotkeys) {
  useEffect(() => {
    if (!keys.enabled) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (typing(e.target)) return;
      if (document.querySelector('[role="menu"], [role="dialog"], [role="listbox"]')) return;
      switch (e.key) {
        case "j":
        case "ArrowDown":
          e.preventDefault();
          keys.onNext();
          break;
        case "k":
        case "ArrowUp":
          e.preventDefault();
          keys.onPrev();
          break;
        case "Enter":
          // A focused button or link keeps its Enter, but for the open row.
          if ((e.target as Element | null)?.closest?.("button:not([aria-current]), a")) break;
        // falls through
        case "s":
          e.preventDefault();
          keys.onSend();
          break;
        case "r":
          e.preventDefault();
          keys.onRevise();
          break;
        case "d":
          e.preventDefault();
          keys.onSkip();
          break;
        case "e":
          e.preventDefault();
          keys.onEdit();
          break;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keys]);
}

/** DOM ids the hotkeys focus; the item pane renders them. */
export const REVIEW_DRAFT_ID = "review-draft";
export const REVIEW_REVISE_ID = "review-revise";
