"use client";

import { ShieldAlert, X } from "lucide-react";

// The composer's note above a prompt link's text (lib/prompt-link.ts): the
// link carried hidden characters, which were removed, or it was cut short.
export function PromptLinkNote({ text, onDismiss }: { text: string; onDismiss: () => void }) {
  return (
    <div role="status" className="flex items-start gap-2 border-b border-amber-500/20 bg-amber-500/10 px-3 py-2 text-[12.5px] text-amber-700 dark:text-amber-300">
      <ShieldAlert className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{text}</span>
      <button type="button" onClick={onDismiss} aria-label="Dismiss" className="rounded p-0.5 hover:bg-amber-500/15">
        <X className="size-3" />
      </button>
    </div>
  );
}
