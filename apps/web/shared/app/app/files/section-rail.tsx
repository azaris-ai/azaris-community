"use client";

import { SECTIONS, type SectionKey } from "@/lib/agent-skills";
import { cn } from "@/lib/utils";
import { UnsavedDot } from "./unsaved-dot";

// SectionRail is the left-hand list of what an agent is made of. Each entry
// carries its file count so the shape of the agent reads at a glance; on
// narrow screens it becomes a horizontal strip above the section pane.
export function SectionRail({
  keys,
  counts,
  active,
  onSelect,
  unsaved,
}: {
  keys: SectionKey[];
  counts: Partial<Record<SectionKey, number>>;
  active: SectionKey;
  onSelect: (key: SectionKey) => void;
  /** The sections that hold an unsaved edit. */
  unsaved?: ReadonlySet<SectionKey>;
}) {
  return (
    <nav
      aria-label="File sections"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-2 py-1.5 @2xl:w-36 @5xl:w-44 @2xl:flex-col @2xl:overflow-visible @2xl:border-b-0 @2xl:border-r @2xl:py-3"
    >
      {keys.map((key) => {
        const isActive = key === active;
        const count = counts[key] ?? 0;
        return (
          <button
            key={key}
            type="button"
            onClick={() => onSelect(key)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "relative flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors @2xl:w-full",
              isActive
                ? "bg-primary/10 text-foreground"
                : "text-muted-foreground hover:bg-muted/40 hover:text-foreground",
            )}
          >
            {isActive && (
              <span
                aria-hidden
                className="absolute bottom-1.5 left-0 top-1.5 hidden w-0.5 rounded-full bg-primary @2xl:block"
              />
            )}
            <span className="truncate @2xl:flex-1">{SECTIONS[key].label}</span>
            {unsaved?.has(key) && <UnsavedDot />}
            <span
              className={cn(
                "text-[11px] tabular-nums",
                isActive ? "text-muted-foreground" : "text-muted-foreground/60",
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
