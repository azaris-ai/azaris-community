"use client";

import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Loader2, RotateCw } from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";
import { cronsOptions, cronUsageOptions } from "@/lib/queries/crons";
import { routinesOptions } from "@/lib/queries/routines";
import { queryKeys } from "@/lib/query-keys";
import { routineStarters } from "@/lib/routine-starters";
import type { CronJob, RoutineRunSession } from "@/lib/types";
import { RoutineCard } from "./routine-card";
import { RoutineComposer } from "./routine-composer";
import { RoutineForm } from "./routine-form";
import { RoutinesSkeleton } from "./routines-skeleton";

/** Stands in for the routines: why there are none to show, and a way on. */
export interface RoutinesNotice {
  text: string;
  action?: { label: string; onClick: () => void };
}

// RoutinesScreen manages the agent's scheduled tasks ("routines"): what each
// did, and create / edit / pause / resume / run / delete. The app shows it
// anew (a new key) for another agent, so an open form can never save one
// agent's routine onto another.
export function RoutinesScreen({
  agentId,
  agentName: name,
  description,
  highlightJob,
  notice,
  onAskInChat,
  onOpenRun,
}: {
  agentId: string;
  agentName?: string;
  /** What the agent is for: picks the starters. */
  description?: string | null;
  /** The routine a link points to. */
  highlightJob?: string | null;
  notice?: RoutinesNotice;
  /** Opens a chat with the agent, with `text` in the message box. */
  onAskInChat: (text?: string) => void;
  onOpenRun: (job: CronJob, run: RoutineRunSession) => void;
}) {
  const agentName = name?.trim() || "your agent";
  const queryClient = useQueryClient();
  // The routines, where each delivers and what each cost are three queries
  // (lib/queries): a revisit paints from cache while they are read again, and
  // the list never waits for the costs. Only the first one's failure shows.
  const enabled = !notice;
  const cronsQuery = useQuery({ ...cronsOptions(agentId), enabled });
  const routinesQuery = useQuery({ ...routinesOptions(agentId), enabled });
  const usageQuery = useQuery({ ...cronUsageOptions(agentId), enabled });
  const data = cronsQuery.data;
  const error = cronsQuery.error ? apiErrorMessage(cronsQuery.error, "Couldn't read the routines.") : null;
  const deliveryEnabled = Boolean(routinesQuery.data?.enabled);
  const deliveries = routinesQuery.data?.routines ?? {};
  const channels = routinesQuery.data?.channels ?? [];
  const usage = usageQuery.data?.available ? usageQuery.data : null;
  const [editing, setEditing] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const readAgain = useCallback(
    () =>
      Promise.all(
        [queryKeys.crons, queryKeys.routines, queryKeys.cronUsage].map((key) =>
          queryClient.invalidateQueries({ queryKey: key(agentId) }),
        ),
      ),
    [agentId, queryClient],
  );
  const refresh = async () => {
    setRefreshing(true);
    await readAgain();
    setRefreshing(false);
  };

  const loading = refreshing || (enabled && cronsQuery.isPending);
  const jobs = data?.jobs ?? [];
  const edited = jobs.find((job) => job.id === editing);
  const changed = () => void readAgain();

  return (
    <div className="@container/page h-full overflow-y-auto bg-background">
      <div className="p-6 @3xl/page:p-10"><div className="mx-auto max-w-3xl">
        <header className="mb-6 flex items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              Routines
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              What {agentName} does on its own, on a schedule. See each run,
              and pause or change anything.
            </p>
          </div>
          {!notice && (
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-50"
            >
              {loading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RotateCw className="size-3.5" />
              )}
              Refresh
            </button>
          )}
        </header>

        {!notice && data?.available && (
          <RoutineComposer
            agentId={agentId}
            agentName={agentName}
            deliveryEnabled={deliveryEnabled}
            channels={channels}
            starters={jobs.length === 0 && !loading ? routineStarters(description) : []}
            onCreated={changed}
            onAskInChat={onAskInChat}
          />
        )}

        {edited && (
          <RoutineForm
            key={edited.id}
            agentId={agentId}
            job={edited}
            delivery={deliveries[edited.id]}
            deliveryEnabled={deliveryEnabled}
            channels={channels}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              changed();
            }}
          />
        )}

        {!notice && error && (
          <div role="alert" className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
            {error}
          </div>
        )}

        {notice ? (
          <Empty {...notice} />
        ) : !data ? (
          !error && <RoutinesSkeleton />
        ) : !data.available ? (
          <Empty text={unavailableMessage(data.reason)} />
        ) : (
          jobs.length > 0 && (
            <ul className="space-y-3">
              {jobs.map((job) => (
                <RoutineCard
                  key={job.id}
                  job={job}
                  agentId={agentId}
                  agentName={name}
                  delivery={deliveryEnabled ? deliveries[job.id] : undefined}
                  channels={channels}
                  usage={usage?.jobs.find((u) => u.id === job.id)}
                  windowDays={usage?.window_days ?? 7}
                  makeFree={Boolean(usage?.make_free)}
                  highlighted={job.id === highlightJob}
                  onEdit={() => setEditing(job.id)}
                  onChanged={changed}
                  onAskInChat={onAskInChat}
                  onOpenRun={onOpenRun}
                />
              ))}
            </ul>
          )
        )}
      </div></div>
    </div>
  );
}

function Empty({ text, action }: RoutinesNotice) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-muted/10 px-6 py-12 text-center">
      <CalendarClock className="size-7 text-muted-foreground/40" />
      <p className="text-[13px] text-muted-foreground">{text}</p>
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-1 inline-flex h-8 items-center rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}

function unavailableMessage(reason?: string): string {
  switch (reason) {
    case "not_running":
      return "Start the runtime to view its scheduled tasks.";
    case "not_provisioned":
      return "This agent has no runtime yet. Start it to provision one.";
    case "external":
      return "Manage schedules on the machine that runs your Hermes gateway.";
    default:
      return "Routines are unavailable right now.";
  }
}
