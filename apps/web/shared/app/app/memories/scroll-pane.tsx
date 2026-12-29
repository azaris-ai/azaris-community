import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * The scrolling half of a Memories pane. The page itself never scrolls: each
 * pane pins its head and scrolls its own list here, in the room the pane has
 * left, so both lists stay in view. A fade at each edge says the list
 * goes on; the fades sit over the list, above its sticky day headers.
 */
export function ScrollPane({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("relative min-h-0 flex-1", className)}>
      <div className="h-full overflow-y-auto overscroll-contain pr-1.5">
        {children}
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 z-[2] h-3 bg-linear-to-b from-background to-transparent"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 z-[2] h-8 bg-linear-to-t from-background to-transparent"
      />
    </div>
  );
}
