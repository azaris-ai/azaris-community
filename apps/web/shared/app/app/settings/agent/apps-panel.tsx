"use client";

import { useState, type ReactNode } from "react";
import { Info, Plus } from "lucide-react";

import { AccessSwitch } from "@/app/app/integrations/agent-access";
import { cn } from "@/lib/utils";

// Agent settings → Apps & tools: every connected app, a row per account,
// with a switch for THIS agent. The question it answers is "what can this
// agent touch?". The app's own card asks the other way round ("who can use
// Stripe?"); both save the same rule.

export function AppsPanel({
  agentName,
  intro,
  on,
  count,
  error,
  onConnect,
  emptyText,
  housemates,
  children,
}: {
  agentName: string;
  intro: string;
  on: number;
  /** Connected apps. Undefined while they load. */
  count?: number;
  error?: string | null;
  /** Opens where an app is connected. Left out for someone who may not. */
  onConnect?: () => void;
  emptyText: string;
  /** Other agents on the same computer: switching an app off takes it out of
   * the agent's tools, not out of reach of its terminal. */
  housemates: string[];
  /** The rows (AppAccessRow). */
  children: ReactNode;
}) {
  return (
    <section aria-labelledby="apps-title">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id="apps-title" className="text-[15px] font-semibold text-foreground">
          Apps
        </h3>
        {count ? (
          <span className="text-[12.5px] text-muted-foreground">
            {on} of {count} on
          </span>
        ) : null}
      </div>
      <p className="mb-3 mt-0.5 text-[13px] text-muted-foreground">{intro}</p>
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
          {error}
        </p>
      )}
      {count === undefined ? (
        !error && <div className="h-40 animate-pulse rounded-xl border border-border bg-card/40" />
      ) : count === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/10 px-4 py-5">
          <p className="text-[13px] font-medium text-foreground">No apps connected yet</p>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">{emptyText}</p>
          {onConnect && (
            <button
              type="button"
              onClick={onConnect}
              className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg bg-primary px-3.5 text-[13px] font-medium text-primary-foreground"
            >
              <Plus className="size-4" />
              Connect an app
            </button>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/40">
          {children}
          {onConnect && (
            <li>
              <button
                type="button"
                onClick={onConnect}
                className="flex w-full items-center gap-2.5 px-4 py-3 text-left text-[13.5px] text-primary transition-colors hover:bg-muted/20"
              >
                <Plus className="size-4" />
                Connect another app
              </button>
            </li>
          )}
        </ul>
      )}
      {count && housemates.length > 0 ? (
        <p className="mt-3 flex gap-2 text-[12.5px] leading-5 text-muted-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {agentName} shares a computer with {joinNames(housemates)}. Switching an app off takes it out of {agentName}
            &apos;s tools, but with its terminal {agentName} can still open files the others keep on that computer.
          </span>
        </p>
      ) : null}
    </section>
  );
}

/** "Atlas, Fern and Sage" */
export function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function AppAccessRow({
  icon,
  name,
  account,
  agentName,
  on,
  disabled,
  error,
  onChange,
}: {
  /** The app's logo, 36 px square. */
  icon: ReactNode;
  name: string;
  account?: string;
  agentName: string;
  on: boolean;
  disabled?: boolean;
  error?: string | null;
  /** Resolves to whether it was saved. */
  onChange: (on: boolean) => Promise<boolean>;
}) {
  const [saved, setSaved] = useState<string | null>(null);
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-center gap-3.5">
        <span className={cn("shrink-0 transition-opacity", !on && "opacity-45")}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium text-foreground">{name}</span>
          {account && <span className="block truncate text-[12.5px] text-muted-foreground">{account}</span>}
        </span>
        <AccessSwitch
          on={on}
          label={`${name}${account ? ` (${account})` : ""} for ${agentName}`}
          disabled={disabled}
          onChange={async (next) => {
            setSaved(null);
            // What changed, not how it lands: a restart that needs happens
            // on its own once the agent is idle.
            if (await onChange(next)) setSaved(`Switched ${next ? "on" : "off"} for ${agentName}.`);
          }}
        />
      </div>
      {(saved || error) && (
        <p
          role={error ? "alert" : "status"}
          className={cn("mt-1.5 pl-[3.125rem] text-[12px]", error ? "text-red-300" : "text-emerald-300/90")}
        >
          {error || saved}
        </p>
      )}
    </li>
  );
}
