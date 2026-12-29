"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { onSectionHash, writeSectionHash } from "@/lib/section-hash";
import { cn } from "@/lib/utils";

// The settings pages' shared shape: a rail of sections beside the content
// where the page is wide, a scrolling tab row where it is narrow, and one
// section shown at a time with its heading and a line on what it holds. A
// panel stays mounted once it is open, so switching never drops an unsaved
// edit. The open section is mirrored in the address (#voice), so a reload or
// a shared link lands on it.
//
// Wide and narrow are the page's, not the window's: these sit inside the
// container settings-frame.tsx draws.

export interface SectionDef<Id extends string> {
  id: Id;
  label: string;
  icon: LucideIcon;
  blurb: string;
  /** A short state shown in the row without opening it: the AI model an
   * agent runs on, the standing of a plan. `missing` shows it amber. */
  summary?: { label: string; missing: boolean } | null;
}

/** The section rail. `prefix` namespaces the tab and panel ids so two rails
 * on one document never collide. */
export function SectionNav<Id extends string>({
  sections,
  current,
  onSelect,
  prefix,
  label,
}: {
  sections: SectionDef<Id>[];
  current: Id;
  onSelect: (id: Id) => void;
  prefix: string;
  label: string;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = sections.findIndex((s) => s.id === current);
    const count = sections.length;
    const to = {
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: count - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = sections[(to + count) % count];
    onSelect(next.id);
    document.getElementById(`${prefix}-tab-${next.id}`)?.focus();
  }

  // On a phone the row is wider than the screen: the open tab is scrolled
  // into the row, on a tap and on a #hash landing, and each edge fades while
  // there is more to scroll that way, so the hidden tabs read as hidden, not
  // missing. The row scrolls itself, never the page. Nothing happens where
  // the rail is a column that doesn't overflow.
  const railRef = useRef<HTMLDivElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const update = () => {
      const max = rail.scrollWidth - rail.clientWidth;
      setFade({ left: rail.scrollLeft > 2, right: max - rail.scrollLeft > 2 });
    };
    update();
    rail.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    // The page also gets wider when the sidebar beside it closes.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    observer?.observe(rail);
    return () => {
      rail.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [sections.length]);
  const settled = useRef(false);
  useEffect(() => {
    const rail = railRef.current;
    const tab = document.getElementById(`${prefix}-tab-${current}`);
    if (!rail || !tab || rail.scrollWidth <= rail.clientWidth) return;
    const pad = 32;
    const r = rail.getBoundingClientRect();
    const t = tab.getBoundingClientRect();
    const delta = t.left < r.left + pad ? t.left - r.left - pad : t.right > r.right - pad ? t.right - r.right + pad : 0;
    const still = !settled.current || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    settled.current = true;
    if (delta) rail.scrollBy({ left: delta, behavior: still ? "auto" : "smooth" });
  }, [current, prefix]);
  const mask =
    fade.left || fade.right
      ? `linear-gradient(to right, ${fade.left ? "transparent 0, black 28px" : "black 0"}, ${
          fade.right ? "black calc(100% - 36px), transparent 100%" : "black 100%"
        })`
      : undefined;

  return (
    <div
      ref={railRef}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={mask ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
      // Narrow, the row stays under the bar while the section scrolls.
      className="sticky top-0 z-10 -mx-4 flex gap-1 overflow-x-auto border-b border-border bg-background px-4 pb-px [scrollbar-width:none] @xl:-mx-6 @xl:px-6 @3xl:top-8 @3xl:mx-0 @3xl:flex-col @3xl:self-start @3xl:overflow-visible @3xl:border-b-0 @3xl:px-0 @3xl:pb-0 [&::-webkit-scrollbar]:hidden"
    >
      {sections.map((s) => {
        const selected = s.id === current;
        const summary = s.summary ?? null;
        const Icon = s.icon;
        return (
          <button
            key={s.id}
            id={`${prefix}-tab-${s.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={`${prefix}-panel-${s.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(s.id)}
            className={cn(
              "relative flex shrink-0 items-center gap-2.5 whitespace-nowrap px-3 py-2.5 text-[13.5px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/60",
              // Narrow: an underlined tab. Wide: a filled rail row.
              "-mb-px border-b-2 @3xl:mb-0 @3xl:rounded-lg @3xl:border-b-0",
              selected
                ? "border-primary font-medium text-foreground @3xl:bg-muted/70"
                : "border-transparent text-muted-foreground hover:text-foreground @3xl:hover:bg-muted/40",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span className="@3xl:flex-1 @3xl:text-left">{s.label}</span>
            {summary && (
              <>
                <span
                  className={cn(
                    "hidden max-w-24 truncate text-[12px] @3xl:inline",
                    summary.missing ? "text-amber-600 dark:text-amber-300" : "text-muted-foreground",
                  )}
                >
                  {summary.label}
                </span>
                {summary.missing && (
                  <span className="size-1.5 rounded-full bg-amber-400 @3xl:hidden" aria-label={summary.label} />
                )}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** One section's panel: hidden unless open, headed by its label and blurb. */
export function SectionPanel<Id extends string>({
  id,
  section,
  sections,
  prefix,
  lazy = false,
  children,
}: {
  id: Id;
  section: Id;
  sections: SectionDef<Id>[];
  prefix: string;
  /** Mount the contents the first time the section opens, then keep them:
   * a hidden panel otherwise loads its data on every visit to the page. */
  lazy?: boolean;
  children: ReactNode;
}) {
  const def = sections.find((s) => s.id === id);
  const [opened, setOpened] = useState(id === section);
  if (id === section && !opened) setOpened(true);
  return (
    <div role="tabpanel" id={`${prefix}-panel-${id}`} aria-labelledby={`${prefix}-tab-${id}`} hidden={id !== section}>
      <div className="mb-5">
        <h2 className="text-[18px] font-semibold tracking-tight text-foreground">{def?.label}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">{def?.blurb}</p>
      </div>
      {(!lazy || opened) && children}
    </div>
  );
}

const readHash = () => window.location.hash.slice(1);
const open = new Set<() => void>();
function subscribe(update: () => void) {
  open.add(update);
  const stop = onSectionHash(update);
  return () => {
    open.delete(update);
    stop();
  };
}

/** The open section, mirrored in the address. Opens on the hash's section,
 * else on `fallback` until the hash names a known one (a section that
 * appears later). */
export function useSectionHash<Id extends string>(ids: Id[], fallback: Id): [Id, (id: Id) => void] {
  // Read while rendering, not in an effect, which painted `fallback` for a
  // frame and loaded its data too. A page a server rendered is the exception:
  // the server never sees the hash, so its render and the browser's first
  // open on `fallback`, and the hash's section follows right after.
  const hash = useSyncExternalStore(subscribe, readHash, () => "");
  const section = (ids as string[]).includes(hash) ? (hash as Id) : fallback;
  function setSection(id: Id) {
    writeSectionHash(id);
    open.forEach((update) => update());
  }
  return [section, setSection];
}
