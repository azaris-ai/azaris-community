"use client";

import { useId, useMemo, useState, type ReactNode } from "react";
import { BarChart3, Loader2, RotateCw } from "lucide-react";

import { planNames, shareOf, type AgentUsage, type UsagePlan } from "@/lib/usage-plans";
import {
  addUp,
  axisMax,
  barHeight,
  barName,
  CHART_DAYS,
  chartFigure,
  formatCost,
  formatTokens,
  shortDay,
  type UsageSession,
  type UsageSum,
} from "@/lib/usage-sums";
import { cn } from "@/lib/utils";
import { UsagePlans, type PlanParts } from "./usage-plans";
import { UsageSkeleton } from "./usage-skeleton";

export interface UsageScreenProps extends PlanParts {
  /** The agent whose sessions are counted. */
  name: string;
  /** Missing until they are known. */
  plans?: UsagePlan[];
  /** What each agent used of them, when there is more than one agent. */
  byAgent?: AgentUsage;
  /** Missing until they are read. */
  sessions?: UsageSession[];
  /** Counts only tokens: its dollars would say nothing, or the wrong thing. */
  tokensOnly?: boolean;
  /** Leaves out what the agent used, when only its plan matters. */
  plansOnly?: boolean;
  /** Why there is nothing to count. */
  notice?: string;
  error?: string | null;
  loading?: boolean;
  onRefresh?: () => void;
  /** Between the title and the plans. */
  children?: ReactNode;
  /** After everything else. */
  footer?: ReactNode;
}

/** What is left of the owner's plans, and what one agent used. */
export function UsageScreen({
  name,
  plans,
  byAgent,
  sessions,
  tokensOnly: onlyTokens = false,
  plansOnly = false,
  notice,
  error,
  loading = false,
  onRefresh,
  children,
  footer,
  ...parts
}: UsageScreenProps) {
  const sum = useMemo(() => addUp(sessions ?? []), [sessions]);
  // Without prices, dollars would all read as zero.
  const tokensOnly = onlyTokens || !sum.cost;
  const planned = !!plans?.length;
  const counts = !planned || !plansOnly;
  return (
    <div className="@container/page h-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-[calc(56rem+3rem)] p-6 @3xl/page:max-w-[calc(56rem+5rem)] @3xl/page:p-10">
        <header className="mb-6 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">{planned || tokensOnly ? "Usage" : "Usage & cost"}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {planned
                ? counts
                  ? `What is left of your plans, and what ${name} used.`
                  : "What is left of your plans. All your agents share them."
                : `${tokensOnly ? "Token usage" : "Token and dollar spend"} for ${name} across all channels.`}
            </p>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
            >
              {loading ? <Loader2 className="size-3.5 animate-spin" /> : <RotateCw className="size-3.5" />}
              Refresh
            </button>
          )}
        </header>

        {children && <div className="mb-8">{children}</div>}

        {planned && (
          <>
            <UsagePlans plans={plans} {...parts} />
            <p className={cn(FINE, "mt-3")}>
              How much of each limit is left, and the time until it is full again. The line on a bar is where even use would be. Limits
              count everything you do with an account, also outside Azaris.
            </p>
            {byAgent && <ByAgent plans={plans} usage={byAgent} />}
            {counts && <h2 className="mb-4 mt-10 text-sm font-medium text-foreground">Used by {name}</h2>}
          </>
        )}

        {!plans ? (
          <UsageSkeleton />
        ) : !counts ? null : error ? (
          <p role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
            {error}
          </p>
        ) : notice ? (
          <Empty>{notice}</Empty>
        ) : !sessions ? (
          <UsageSkeleton />
        ) : !sum.count ? (
          <Empty>No sessions yet — nothing to chart.</Empty>
        ) : (
          <Counts sum={sum} tokensOnly={tokensOnly} />
        )}

        {footer && <div className="mt-10 space-y-6">{footer}</div>}
      </div>
    </div>
  );
}

const LABEL = "mb-3 text-[11px] font-medium uppercase tracking-[0.15em] text-muted-foreground/70";
const FINE = "text-[11px] text-muted-foreground/60";

/** "Atlas, Fern and 3 more" */
const named = (names: string[]) => (names.length > 4 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", "));

/** Who used the plans. A plan doesn't say, so it is worked out from the
 * agents' own records. */
function ByAgent({ plans, usage: { days, plans: used, missing } }: { plans: UsagePlan[]; usage: AgentUsage }) {
  const shown = plans.flatMap((plan) => used.filter((u) => u.provider === plan.provider).map((u) => ({ ...u, name: plan.name ?? planNames[plan.provider] ?? plan.provider })));
  if (!shown.length) return null;
  return (
    <div className="mt-10 space-y-6">
      {shown.map((plan) => (
        <Breakdown
          key={plan.provider}
          title={`Who used ${plan.name} · last ${days} days`}
          shares
          format={shareOf}
          rows={plan.agents.map((a) => ({
            key: a.id,
            name: a.name,
            value: a.share,
            meta: `${a.chats} chat${a.chats === 1 ? "" : "s"} · ${formatTokens(a.tokens)} tokens`,
          }))}
        />
      ))}
      <p className={FINE}>
        Shares are estimates of what each agent used in Azaris. Answers count more than what an agent reads, and what it reads again counts less.
        {!!missing.length && ` ${named(missing)} can’t be counted right now.`}
      </p>
    </div>
  );
}

function Counts({ sum, tokensOnly }: { sum: ReturnType<typeof addUp>; tokensOnly: boolean }) {
  const format = tokensOnly ? formatTokens : formatCost;
  const value = (row: { cost: number; tokens: number }) => (tokensOnly ? row.tokens : row.cost);
  const rows = (sums: UsageSum[], more?: (s: UsageSum) => string) =>
    [...sums]
      .sort((a, b) => value(b) - value(a) || b.tokens - a.tokens)
      .map((s) => ({
        key: s.key,
        name: s.label,
        value: value(s),
        meta: `${s.sessions} ${s.run ? "run" : "session"}${s.sessions === 1 ? "" : "s"}${more?.(s) ?? ""}${s.note ? ` · ${s.note}` : ""}`,
      }));
  return (
    <div className="space-y-8">
      <section className="grid grid-cols-2 gap-3 @xl/page:grid-cols-4">
        {tokensOnly ? (
          <>
            <Stat label="Tokens">{formatTokens(sum.tokens)}</Stat>
            <Stat label="Input">{formatTokens(sum.input)}</Stat>
            <Stat label="Output">{formatTokens(sum.output)}</Stat>
            <Stat label="Sessions">{sum.count}</Stat>
          </>
        ) : (
          <>
            <Stat label="Est. model cost" hint="At providers’ list prices">
              {formatCost(sum.cost)}
            </Stat>
            <Stat label="Tokens" hint={`${formatTokens(sum.input)} in · ${formatTokens(sum.output)} out`}>
              {formatTokens(sum.tokens)}
            </Stat>
            <Stat label="Sessions">{sum.count}</Stat>
            <Stat label="Avg / session">{formatCost(sum.cost / sum.count)}</Stat>
          </>
        )}
      </section>
      <DailyChart
        title={`${tokensOnly ? "Daily tokens" : "Est. model cost"} · last ${CHART_DAYS} days`}
        days={sum.days.map((d) => ({ day: d.day, value: value(d) }))}
        format={format}
        estimate={!tokensOnly}
      />
      <Breakdown title="By model" format={format} rows={rows(sum.models, tokensOnly ? undefined : (m) => ` · ${formatTokens(m.tokens)} tok`)} />
      <Breakdown title="By channel" format={format} rows={rows(sum.channels)} />
      {!tokensOnly && (
        <p className={FINE}>Costs are estimates at list prices, from your agent’s own records. Your provider’s bill is what counts.</p>
      )}
    </div>
  );
}

function Stat({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card/40 p-4">
      <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground/60">{label}</p>
      <p className="mt-1.5 text-xl font-semibold tracking-tight text-foreground">{children}</p>
      {hint && <p className={cn(FINE, "mt-0.5")}>{hint}</p>}
    </div>
  );
}

/** Each bar is a button: a tap, a click or keyboard focus selects its day, a
 * mouse over it previews one, and the caption above reads that day out. */
function DailyChart({
  title,
  days,
  format,
  estimate,
}: {
  title: string;
  days: { day: string; value: number }[];
  format: (n: number) => string;
  /** The values are list-price estimates: each figure says "est.". */
  estimate: boolean;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const titleId = useId();
  const top = axisMax(days.map((d) => d.value));
  const at = hover ?? selected;
  const shown = at == null ? undefined : days[at];
  return (
    <section>
      <h2 id={titleId} className={LABEL}>
        {title}
      </h2>
      <div className="rounded-xl border border-border bg-card/40 p-4">
        <div className="mb-1.5 flex h-4 items-end justify-between gap-3 tabular-nums">
          {/* The top gridline's value, sitting on the line. */}
          <span className="shrink-0 text-[10px] text-muted-foreground/50">
            {top > 0 && (
              <>
                <span className="sr-only">Scale top: </span>
                {chartFigure(format(top), estimate)}
              </>
            )}
          </span>
          {shown ? (
            <p className="min-w-0 truncate text-[11px] text-muted-foreground">
              {shortDay(shown.day)} · {estimate && "est. "}
              <span className="font-semibold text-foreground">{format(shown.value)}</span>
            </p>
          ) : (
            <p className="min-w-0 truncate text-[11px] text-muted-foreground/50">Select a bar to see that day</p>
          )}
        </div>
        <div className="relative h-32">
          {top > 0 && <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 border-t border-border/70" />}
          {/* Each button spans its bar's whole column, gap included, so the
              tap target is wider than the painted bar. */}
          <div
            role="group"
            aria-labelledby={titleId}
            className="relative -mx-[3px] flex h-full items-stretch"
            onPointerLeave={() => setHover(null)}
          >
            {days.map((d, i) => (
              <button
                key={d.day}
                type="button"
                aria-label={barName(d.day, format(d.value), estimate)}
                aria-pressed={selected === i}
                onClick={() => setSelected(i)}
                onFocus={() => setSelected(i)}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setHover(i);
                }}
                className="flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-md px-[3px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span
                  className={cn("block w-full rounded-t transition-colors", at === i ? "bg-primary/70" : "bg-primary/40")}
                  style={{ height: barHeight(d.value, top) }}
                />
              </button>
            ))}
          </div>
        </div>
        <div className="mt-2 flex justify-between text-[10px] text-muted-foreground/50">
          <span>{shortDay(days[0].day)}</span>
          <span>{shortDay(days[days.length - 1].day)}</span>
        </div>
      </div>
    </section>
  );
}

function Breakdown({
  title,
  rows,
  format,
  shares = false,
}: {
  title: string;
  /** The values are parts of a whole, not of the biggest one. */
  shares?: boolean;
  rows: { key: string; name: string; meta: string; value: number }[];
  format: (n: number) => string;
}) {
  const max = shares ? 1 : Math.max(0, ...rows.map((r) => r.value));
  return (
    <section>
      <h2 className={LABEL}>{title}</h2>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.key} className="relative overflow-hidden rounded-lg border border-border/70 bg-card/40 px-3 py-2.5">
            <div className="absolute inset-y-0 left-0 bg-primary/[0.06]" style={{ width: max > 0 ? `${(r.value / max) * 100}%` : "0%" }} />
            <div className="relative flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className={cn("truncate text-foreground", shares ? "text-[13px]" : "font-mono text-[12.5px]")}>{r.name}</p>
                <p className={FINE}>{r.meta}</p>
              </div>
              <p className="shrink-0 text-[13px] font-semibold text-foreground">{format(r.value)}</p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const Empty = ({ children }: { children: string }) => (
  <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-muted/10 px-6 py-12 text-center">
    <BarChart3 className="size-7 text-muted-foreground/40" />
    <p className="text-[13px] text-muted-foreground">{children}</p>
  </div>
);
