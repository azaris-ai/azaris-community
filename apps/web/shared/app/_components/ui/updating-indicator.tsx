import { Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";

// UpdatingIndicator is the quiet sign that cached content is being
// revalidated: the page keeps showing what it has instead of a spinner.
export function UpdatingIndicator({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center", className)} role="status">
      <Loader2 className="size-3 animate-spin text-muted-foreground/60" aria-hidden />
      <span className="sr-only">Updating…</span>
    </span>
  );
}
