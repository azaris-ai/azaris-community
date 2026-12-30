import { Cloud, Monitor } from "lucide-react";

import { cn } from "@/lib/utils";

// The desktop app has two places in one window: the workspace on this computer
// and Azaris Cloud. This is the switch between them, at the foot of Cloud's
// sidebar. Community has Cloud in its account menu instead. In a browser there
// is nothing to switch, so it isn't drawn.

export type Place = "computer" | "cloud";

const PLACES = [
  { id: "computer", label: "Local", name: "This computer", icon: Monitor },
  { id: "cloud", label: "Cloud", name: "Azaris Cloud", icon: Cloud },
] as const;

export function PlaceSwitch({
  current,
  onSwitch,
  compact = false,
}: {
  current: Place;
  /** Goes to the other place. Picking the one already open does nothing. */
  onSwitch: () => void;
  /** Icons only, under the faces. */
  compact?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label="Where you are working"
      className={cn(
        "flex shrink-0 gap-0.5 rounded-xl bg-background/60 p-1",
        compact ? "flex-col" : "mb-1.5 w-full",
      )}
    >
      {PLACES.map(({ id, label, name, icon: Icon }) => {
        const here = id === current;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={here}
            aria-label={`${label}: ${name}`}
            title={name}
            onClick={() => {
              if (!here) onSwitch();
            }}
            className={cn(
              "flex h-8 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-medium transition-colors",
              compact ? "w-8" : "flex-1 px-2",
              here
                ? "cursor-default bg-foreground/[0.09] text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4 shrink-0" />
            {!compact && label}
          </button>
        );
      })}
    </div>
  );
}
