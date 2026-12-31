"use client";

import { useRef, useState } from "react";
import { Check, ChevronsUpDown, Cloud, Monitor } from "lucide-react";

import { Menu, MenuItem } from "@/app/_components/ui/menu";
import { OverlaysOnBody } from "@/app/_components/ui/overlay-host";
import { cn } from "@/lib/utils";

// The desktop app has two servers in one window: this computer and Azaris
// Cloud. This is the menu of them, above Integrations at the foot of both
// sidebars. In a browser there is nothing to switch, so it isn't drawn.

export type Place = "computer" | "cloud";

function places() {
  const mac = /Mac/.test(navigator.userAgent);
  return [
    { id: "computer", name: mac ? "This Mac" : "This computer", note: "Agents that run here", icon: Monitor },
    { id: "cloud", name: "Azaris Cloud", note: "Agents that are always on", icon: Cloud },
  ] as const;
}

export function PlaceSwitch({
  current,
  onSwitch,
  compact = false,
}: {
  current: Place;
  /** Goes to the other place. Picking the one already open only closes the menu. */
  onSwitch: () => void;
  /** Icon only, under the faces. */
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const servers = places();
  const { name, icon: Icon } = servers.find((s) => s.id === current)!;
  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={() => setOpen(!open)}
        aria-label={`Server: ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={compact ? name : undefined}
        className={cn(
          "flex shrink-0 items-center rounded-xl text-[13px] font-medium transition-colors",
          compact ? "size-10 justify-center" : "w-full gap-2.5 p-2 text-left",
          open
            ? "bg-foreground/[0.09] text-foreground"
            : "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
        )}
      >
        <span className={cn("flex shrink-0 items-center justify-center", !compact && "size-8")}>
          <Icon className="size-4.5" />
        </span>
        {!compact && (
          <>
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <ChevronsUpDown className="size-3.5 shrink-0" />
          </>
        )}
      </button>
      {/* On the body: the narrow sidebar is slimmer than the menu. */}
      <OverlaysOnBody.Provider value>
        <Menu
          open={open}
          onOpenChange={setOpen}
          anchorRef={anchor}
          side="top"
          className="w-64"
          aria-label="Servers"
        >
          {servers.map((server) => {
            const here = server.id === current;
            return (
              <MenuItem
                key={server.id}
                role="menuitemradio"
                aria-checked={here}
                icon={<server.icon />}
                onSelect={() => {
                  setOpen(false);
                  if (!here) onSwitch();
                }}
              >
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-foreground">{server.name}</span>
                    <span className="block truncate text-[11.5px] font-normal text-muted-foreground">
                      {server.note}
                    </span>
                  </span>
                  {here && <Check className="size-4 shrink-0 text-primary" />}
                </span>
              </MenuItem>
            );
          })}
        </Menu>
      </OverlaysOnBody.Provider>
    </>
  );
}
