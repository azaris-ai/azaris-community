import type { CSSProperties, ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A first load drawn as the page itself: grey blocks in the loaded layout,
 * pulsing until the answer lands.
 * One `Skeleton` is one block. A composition sits in a `SkeletonPage`, the
 * one element a screen reader hears — "Loading agents" — instead of the
 * blocks, which are hidden from it. */
export function Skeleton({
  className,
  style,
}: {
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      aria-hidden
      style={style}
      className={cn(
        "animate-pulse rounded-md bg-muted/30 motion-reduce:animate-none",
        className,
      )}
    />
  );
}

export function SkeletonPage({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="status" aria-label={label} className={className}>
      {children}
    </div>
  );
}

/** The widths a run of lines cycles through, so a block of them reads as
 * prose rather than a rectangle. */
const LINE_WIDTHS = [92, 68, 80, 44, 86, 58];

/** A run of stand-in lines for a pane whose loaded shape is prose or code
 * (a file opening, a runtime file, a card's body). */
export function SkeletonLines({
  count = 3,
  label,
  className,
}: {
  count?: number;
  label: string;
  className?: string;
}) {
  return (
    <SkeletonPage label={label} className={cn("space-y-2.5", className)}>
      {Array.from({ length: count }, (_, i) => (
        <Skeleton
          key={i}
          className="h-3"
          style={{ width: `${LINE_WIDTHS[i % LINE_WIDTHS.length]}%` }}
        />
      ))}
    </SkeletonPage>
  );
}
