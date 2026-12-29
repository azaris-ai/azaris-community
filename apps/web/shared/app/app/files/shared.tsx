import type { ChangeSource } from "@/lib/types";
import { cn } from "@/lib/utils";

export { formatWhen } from "@/lib/format-when";

// SourceBadge renders the actor behind a revision / learning event: who made
// the change (the customer, an admin, the agent itself, or the system).
const SOURCE_STYLES: Record<ChangeSource, { label: string; cls: string }> = {
  customer: { label: "You", cls: "bg-primary/10 text-primary ring-primary/20" },
  admin: { label: "Admin", cls: "bg-violet-500/10 text-violet-300 ring-violet-500/20" },
  agent: { label: "Agent", cls: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20" },
  system: { label: "System", cls: "bg-muted/40 text-muted-foreground ring-border" },
};

export function SourceBadge({ source }: { source: ChangeSource }) {
  const style = SOURCE_STYLES[source] ?? SOURCE_STYLES.system;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide ring-1 ring-inset",
        style.cls,
      )}
    >
      {style.label}
    </span>
  );
}

// managedBlockNote explains the part of a file Azaris keeps out of view: the
// server hides SOUL.md's identity block and AGENTS.md's toolbox block on read
// and splices them back on save (agentruntime.HideManagedBlock). Takes the
// Profile display path or the Live home-relative path.
export function managedBlockNote(path: string): string | null {
  switch (path) {
    case "Identity/SOUL.md":
    case "SOUL.md":
    case "Instructions/AGENTS.md":
    case "workspace/AGENTS.md":
      return "This file includes an Azaris-managed block, which isn't shown here.";
    default:
      return null;
  }
}
