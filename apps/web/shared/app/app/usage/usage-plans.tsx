"use client";

import Link from "next/link";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Loader2, Ticket } from "lucide-react";

import { Skeleton } from "@/app/_components/ui/skeleton";
import { left, limitName, planNames, readingAge, resetIn, shortReset, timeLeft, type PlanWindow, type UsagePlan } from "@/lib/usage-plans";
import { cn } from "@/lib/utils";

/** A plan's bars are in its own colour; ChatGPT's is the text's. */
const COLORS: Record<string, string> = { "claude-plan": "#d97757", "google-ai-ultra": "#9b87e0" };

export interface PlanParts {
  /** The company's mark, 16 pixels. */
  mark: (provider: string) => ReactNode;
  /** Where an expired sign-in is connected again. */
  settingsHref: string;
  /** Spends a saved reset. */
  onRedeem?: (provider: string) => Promise<void>;
  /** Starts the sign-in that a plan with `offer` needs to show its limits. */
  onShow?: (provider: string) => void;
  /** What else can be done with the plan, at the end of its first line. */
  action?: (provider: string) => ReactNode;
}

/** What is left of every plan, one line for each of its limits: cards on the
 * Usage page, and with `small` a plain list next to the chat. */
export function UsagePlans({ plans, small = false, ...parts }: PlanParts & { plans: UsagePlan[]; small?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const at = Math.max(now, ...plans.map((p) => p.usage.checked));
  return (
    <div className={cn("grid grid-cols-1", small ? "gap-4" : "gap-2.5")}>
      {plans.map((p) => (
        <Plan key={p.provider} plan={p} now={at} small={small} {...parts} />
      ))}
    </div>
  );
}

function Plan({
  plan: { provider, name = planNames[provider] ?? provider, plan, expired, unknown, manage, offer, reading, note, usage },
  now,
  small,
  mark,
  settingsHref,
  onRedeem,
  onShow,
  action,
}: PlanParts & { plan: UsagePlan; now: number; small: boolean }) {
  const [redeeming, setRedeeming] = useState(false);
  const { windows, banked, checked } = usage;
  const manageLink = manage && (
    <a href={manage} target="_blank" rel="noopener noreferrer" className={LINK}>
      Manage usage
    </a>
  );
  async function redeem() {
    setRedeeming(true);
    try {
      await onRedeem?.(provider);
    } finally {
      setRedeeming(false);
    }
  }
  return (
    <section
      aria-label={name}
      data-plan={provider}
      style={{ "--plan": COLORS[provider] ?? "var(--foreground)" } as CSSProperties}
      className={cn("grid grid-cols-1 text-[13px] leading-5", small ? "gap-[7px]" : "gap-2.5 rounded-xl border border-border bg-card/40 p-4")}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
        {mark(provider)}
        <h3 className="text-sm font-semibold text-foreground">{name}</h3>
        {plan && <span>{plan}</span>}
        {(!!banked || action || (manageLink && !unknown)) && (
          <span className="ml-auto flex items-center gap-3">
            {!!banked && (
              <span className="flex items-center gap-1 text-[12px] tabular-nums">
                <Ticket className="size-[13px]" aria-hidden />
                {banked} {banked === 1 ? "reset" : "resets"} saved
              </span>
            )}
            {!unknown && manageLink}
            {action?.(provider)}
          </span>
        )}
      </header>
      {expired ? (
        <Line>
          The sign-in expired.{" "}
          <Link href={settingsHref} className="text-primary hover:underline">
            Connect it again
          </Link>{" "}
          to see what is left.
        </Line>
      ) : unknown && manage ? (
        <Line>
          {name} shows how much of the plan is left. {manageLink}
          {offer && onShow && (
            <>
              {" · "}
              <button type="button" onClick={() => onShow(provider)} className={LINK}>
                Show it here
              </button>
            </>
          )}
        </Line>
      ) : unknown ? (
        <Line>{name} doesn&rsquo;t say how much of the plan is left.</Line>
      ) : windows.length ? (
        windows.map((w) => <Limit key={limitName(w)} window={w} now={now} small={small} />)
      ) : reading ? (
        [0, 1].map((i) => (
          <div key={i} className={cn(LIMIT, small ? SMALL : WIDE)}>
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3" />
          </div>
        ))
      ) : (
        <Line>The limits can&rsquo;t be read right now. Try again in a moment.</Line>
      )}
      {note && <Line>{note}</Line>}
      {usage.stale && !reading && !!checked && !!windows.length && <Line>As of {readingAge(checked, now)}</Line>}
      {onRedeem && !!banked && windows.some((w) => w.used >= 100) && (
        <button
          type="button"
          disabled={redeeming}
          onClick={() => void redeem()}
          className="inline-flex h-8 items-center gap-1.5 justify-self-start rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
        >
          {redeeming ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Ticket className="size-3.5" aria-hidden />}
          Use a usage reset
        </button>
      )}
    </section>
  );
}

const LINK = "whitespace-nowrap text-[12px] font-medium text-foreground underline underline-offset-2";
const Line = ({ children }: { children: ReactNode }) => <p className="text-[12px] leading-[18px] text-muted-foreground">{children}</p>;

const LIMIT = "grid items-center whitespace-nowrap";
const SMALL = "grid-cols-[92px_minmax(0,1fr)_40px_48px] gap-2";
const WIDE = `${SMALL} @lg/page:grid-cols-[104px_minmax(0,1fr)_42px_52px] @lg/page:gap-3`;

function Limit({ window: w, now, small }: { window: PlanWindow; now: number; small: boolean }) {
  const rest = left(w);
  const time = timeLeft(w, now);
  const said = [`${rest}% left`, resetIn(w.reset, now)].filter(Boolean).join(", ");
  return (
    <div className={cn(LIMIT, small ? SMALL : WIDE)} title={said}>
      <span className="truncate">{limitName(w)}</span>
      <div
        role="meter"
        aria-label={limitName(w)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={rest}
        aria-valuetext={said}
        className={cn("relative rounded-[5px] bg-[color-mix(in_srgb,var(--plan)_14%,transparent)]", small ? "h-1.5" : "h-3")}
      >
        <span className="absolute inset-y-0 left-0 rounded-[5px] bg-[var(--plan)] opacity-75" style={{ width: `${rest}%` }} />
        {/* Where even use would be, cut out of the bar on both sides. */}
        {time !== undefined && (
          <span
            data-even
            className={cn(
              "absolute -inset-y-[3px] -ml-px w-0.5 bg-foreground",
              small ? "shadow-[0_0_0_2px_var(--popover)]" : "shadow-[0_0_0_2px_var(--background)]",
            )}
            style={{ left: `clamp(1px, ${time * 100}%, calc(100% - 1px))` }}
          />
        )}
      </div>
      <strong className={cn("text-right font-semibold tabular-nums", rest <= 10 && "text-amber-400")}>{rest}%</strong>
      <span className="text-right text-[12px] tabular-nums text-muted-foreground">{shortReset(w, now)}</span>
    </div>
  );
}
