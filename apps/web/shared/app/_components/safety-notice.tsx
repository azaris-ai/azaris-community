"use client";

import { useState } from "react";

import { findingsToWarn, scanFileText, type ScanFinding } from "@/lib/agent-files";

// SafetyNotice: what Azaris's safety check flags in text the owner is about
// to put in a file the agent starts with. The owner's words are theirs to
// keep, so it never blocks, but it says what saving does. In sentence mode a
// line that reads like an instruction planted by someone else (prompt
// injection) is followed as written. Without it, any flagged line makes the
// agent ignore the whole file.
export type SafetyWarning = {
  findings: ScanFinding[];
  sentenceMode: boolean;
  /** The file's name, e.g. SOUL.md. */
  file: string;
};

export function SafetyNotice({
  warning,
  lead,
  onSave,
  onDismiss,
}: {
  warning: SafetyWarning;
  /** "This file", "The text you pasted", "This description". */
  lead: string;
  /** Save anyway; without it the notice only dismisses. */
  onSave?: () => void;
  onDismiss: () => void;
}) {
  const { findings, sentenceMode, file } = warning;
  const one = findings.length === 1;
  return (
    <div
      role="alert"
      className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-[13px] text-amber-200"
    >
      <p>
        {sentenceMode
          ? `${lead} has ${one ? "a line" : "lines"} that Azaris's safety check reads as an instruction planted by someone else (prompt injection):`
          : `${lead} has ${one ? "a line" : "lines"} that Azaris's safety check flags:`}
      </p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-amber-100/90">
        {findings.slice(0, 3).map((f) => (
          <li key={f.id + f.excerpt} className="break-words">
            {f.excerpt}
            {!sentenceMode && f.hint && <span className="text-amber-200/80"> ({f.hint})</span>}
          </li>
        ))}
      </ul>
      <p className="mt-1.5">
        {sentenceMode
          ? `Your agent will follow ${one ? "it" : "them"} as written.`
          : `While ${one ? "it's" : "they're"} in there, your agent ignores its whole ${file}, including everything else you've written.`}
      </p>
      <div className="mt-2 flex gap-2">
        {onSave && (
          <button
            type="button"
            onClick={onSave}
            className="rounded-md bg-amber-500/20 px-2.5 py-1 text-[12px] font-medium text-amber-100 hover:bg-amber-500/30"
          >
            Save anyway
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-md px-2.5 py-1 text-[12px] text-amber-200/80 hover:bg-amber-500/10"
        >
          {onSave ? "Keep editing" : "Dismiss"}
        </button>
      </div>
    </div>
  );
}

/** What in text is worth a SafetyNotice (null: nothing). A failed check is
 * null too: it is advice and never blocks a save. */
export async function safetyWarning(agentId: string, text: string, file: string): Promise<SafetyWarning | null> {
  if (!text.trim()) return null;
  try {
    const result = await scanFileText(agentId, text, file);
    const findings = findingsToWarn(result);
    return findings.length > 0 ? { findings, sentenceMode: result.sentenceMode, file } : null;
  } catch {
    return null;
  }
}

/** The save-and-paste flow both editors share: check(text) before a save
 * (true: go ahead), onPaste for a textarea, and the notices to render. A file
 * that is not checked is null. */
export function useSafetyCheck(agentId: string, file: string | null = "SOUL.md") {
  const [pending, setPending] = useState<{ text: string; warning: SafetyWarning } | null>(null);
  const [pasted, setPasted] = useState<SafetyWarning | null>(null);
  const [checking, setChecking] = useState(false);

  async function check(text: string): Promise<boolean> {
    if (!file) return true;
    setChecking(true);
    try {
      const warning = await safetyWarning(agentId, text, file);
      if (warning) {
        setPending({ text, warning });
        return false;
      }
      return true;
    } finally {
      setChecking(false);
    }
  }

  function onPaste(text: string) {
    if (!file) return;
    void safetyWarning(agentId, text, file).then(setPasted);
  }

  function reset() {
    setPending(null);
    setPasted(null);
  }

  return { check, onPaste, reset, pending, pasted, checking, dismissPending: () => setPending(null), dismissPasted: () => setPasted(null) };
}
