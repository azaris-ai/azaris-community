"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CalendarClock,
  Clock,
  Gauge,
  Loader2,
  MessageSquareText,
  Moon,
  Pause,
  Pencil,
  Play,
  Send,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";
import { deliveryLabel } from "@/lib/queries/routines";
import { queryKeys } from "@/lib/query-keys";
import {
  makeFreeAsk,
  offersMakeFree,
  routineBadge,
  routineCostLine,
  routineKind,
} from "@/lib/routine-cost";
import { lastRunLabel, nextRunLabel, openRunLabel } from "@/lib/routine-runs";
import { routineWarningLine } from "@/lib/routine-warnings";
import { actOnRoutine } from "@/lib/routines-api";
import type {
  CronJob,
  CronsResponse,
  CronState,
  CronUsageJob,
  RoutineChannel,
  RoutineDelivery,
  RoutineRunSession,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import { formatWhen } from "../files/shared";
import { scheduleLabel } from "./routine-schedule";

// One routine: when it runs, what came of its last run and its last week, and
// what the owner can do with it.
export function RoutineCard({
  job,
  agentId,
  agentName,
  delivery,
  channels,
  usage,
  windowDays,
  makeFree,
  highlighted = false,
  onEdit,
  onChanged,
  onAskInChat,
  onOpenRun,
}: {
  job: CronJob;
  agentId: string;
  agentName?: string;
  /** Where it delivers, where the owner can choose that. */
  delivery?: RoutineDelivery;
  channels: RoutineChannel[];
  /** The routine's last week, once the machine has been read. */
  usage?: CronUsageJob;
  windowDays: number;
  /** The agent can rebuild the job so that it costs less. */
  makeFree: boolean;
  /** The one a link points to: scrolled to and ringed. */
  highlighted?: boolean;
  onEdit: () => void;
  onChanged: () => void;
  /** Opens a chat with this in the message box, for the owner to send. */
  onAskInChat: (text: string) => void;
  /** Shows what the agent did on a run. */
  onOpenRun: (job: CronJob, run: RoutineRunSession) => void;
}) {
  const failing = job.last_status === "error" || job.state === "error";
  const paused = !job.enabled || job.state === "paused";
  // The external leg's last failure, or the runtime's own delivery error for
  // routines it delivers itself.
  const deliveryError = delivery?.last_delivery_error || job.last_delivery_error || null;
  const kind = routineKind(job);
  const badge = routineBadge(kind);
  const costLine = usage ? routineCostLine(kind, usage, windowDays) : null;
  const wasteful = Boolean(usage?.wasteful && usage.enabled);
  const warningLine = paused ? null : routineWarningLine(usage, agentName);
  const cardRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlighted]);
  // "Make it free" hands the owner to their agent with the ask in the chat
  // box, theirs to send.
  const askToMakeFree = () => {
    if (!usage) return;
    onAskInChat(makeFreeAsk(job, usage, windowDays));
  };

  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // The newest run that woke the agent, opened as its conversation.
  const openRun = openRunLabel(usage);

  // Pause, resume and delete show their result at once and snap back if the
  // runtime refuses; run and edit wait for the server, which owns the run
  // timestamps. Every action re-reads the list afterwards.
  const act = async (label: "run" | "pause" | "resume" | "delete") => {
    setBusy(label);
    setActionError(null);
    const key = queryKeys.crons(agentId);
    const optimistic = optimisticCronChange(label, job.id);
    const snapshot = queryClient.getQueryData<CronsResponse>(key);
    if (optimistic) {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<CronsResponse>(key, (prev) =>
        prev ? { ...prev, jobs: optimistic(prev.jobs ?? []) } : prev,
      );
    }
    try {
      await actOnRoutine(agentId, job.id, label);
      onChanged();
    } catch (err) {
      if (optimistic) queryClient.setQueryData(key, snapshot);
      setActionError(apiErrorMessage(err, "Couldn't change the routine."));
    } finally {
      setBusy(null);
      setConfirmingDelete(false);
    }
  };

  return (
    <li
      ref={cardRef}
      id={`routine-${job.id}`}
      className={cn(
        "rounded-xl border bg-card/40 p-4",
        failing ? "border-red-500/25" : warningLine ? "border-amber-500/30" : "border-border",
        highlighted && "ring-2 ring-amber-400/60 ring-offset-2 ring-offset-background",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[14px] font-medium text-foreground" title={job.name}>
            {job.name || "Untitled task"}
          </p>
          <p className="mt-1 flex items-center gap-1.5 font-mono text-[12px] text-muted-foreground">
            <Clock className="size-3.5 shrink-0" />
            {scheduleLabel(job)}
          </p>
          {badge && (
            <p className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[11px] text-emerald-300 ring-1 ring-inset ring-emerald-500/20">
              <Moon className="size-3 shrink-0" />
              {badge}
            </p>
          )}
        </div>
        <StateBadge state={job.state} enabled={job.enabled} />
      </div>

      {job.prompt && (
        <p className="mt-3 line-clamp-3 text-[13px] leading-relaxed text-muted-foreground">
          {job.prompt}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-muted-foreground">
        <Meta
          icon={<CalendarClock className="size-3.5" />}
          label="Next"
          value={job.next_run_at ? nextRunLabel(job.next_run_at) : "—"}
        />
        <Meta label="Last run" value={lastRunLabel(job, usage, formatWhen)} />
        {(delivery || job.deliver) && (
          <Meta
            icon={<Send className="size-3.5" />}
            label="Delivers to"
            value={deliveryLabel(delivery, job, channels)}
          />
        )}
        {job.repeat && (
          <Meta
            label="Runs"
            value={
              job.repeat.times == null
                ? job.repeat.completed.toLocaleString("en-US")
                : `${job.repeat.completed}/${job.repeat.times}`
            }
          />
        )}
        {job.model && <Meta label="Model" value={job.model} />}
        {job.skills && job.skills.length > 0 && (
          <Meta label="Skills" value={job.skills.join(", ")} />
        )}
      </div>

      {costLine && (
        <p
          className={cn(
            "mt-2 flex items-start gap-1.5 text-[12px]",
            wasteful ? "text-amber-200/90" : "text-muted-foreground",
          )}
        >
          <Gauge className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0">{costLine}</span>
        </p>
      )}

      {warningLine && (
        <div className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-2.5 py-2 text-[12px] text-amber-200/90">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0">{warningLine}</span>
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-5">
            <ActionButton
              icon={<Pause className="size-3.5" />}
              label="Pause"
              busy={busy === "pause"}
              disabled={busy !== null}
              onClick={() => void act("pause")}
            />
            <ActionButton
              icon={<Pencil className="size-3.5" />}
              label="Edit schedule"
              disabled={busy !== null}
              onClick={onEdit}
            />
            {offersMakeFree(kind, usage, makeFree) && (
              <ActionButton
                icon={<Sparkles className="size-3.5" />}
                label="Make it free"
                title={`Ask ${agentName ?? "your agent"} to change this routine so it only wakes up when there's something new`}
                disabled={busy !== null}
                accent
                onClick={askToMakeFree}
              />
            )}
          </div>
        </div>
      )}

      {(failing && job.last_error) || job.paused_reason ? (
        <div className="mt-3 flex items-start gap-1.5 rounded-lg border border-red-500/20 bg-red-500/[0.04] px-2.5 py-1.5 text-[12px] text-red-300/90">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            {job.paused_reason || job.last_error}
          </span>
        </div>
      ) : null}

      {!failing && job.last_note && (
        <div className="mt-3 flex items-start gap-1.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-2.5 py-1.5 text-[12px] text-amber-200/90">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{job.last_note}</span>
        </div>
      )}

      {deliveryError && (
        <div className="mt-3 flex items-start gap-1.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-2.5 py-1.5 text-[12px] text-amber-200/90">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">
            Last delivery failed: {deliveryError}
          </span>
        </div>
      )}

      {actionError && (
        <div role="alert" className="mt-3 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-1.5 text-[12px] text-red-300">
          {actionError}
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-3">
        {!warningLine && offersMakeFree(kind, usage, makeFree) && (
          <ActionButton
            icon={<Sparkles className="size-3.5" />}
            label="Make it free"
            title={`Ask ${agentName ?? "your agent"} to change this routine so it only wakes up when there's something new`}
            disabled={busy !== null}
            accent
            onClick={askToMakeFree}
          />
        )}
        {openRun && (
          <ActionButton
            icon={<MessageSquareText className="size-3.5" />}
            label={openRun}
            title="What the agent did on that run"
            disabled={busy !== null}
            onClick={() => usage?.last_session && onOpenRun(job, usage.last_session)}
          />
        )}
        <ActionButton
          icon={<Zap className="size-3.5" />}
          label="Run now"
          busy={busy === "run" || job.running}
          disabled={busy !== null || job.running}
          onClick={() => void act("run")}
        />
        {paused ? (
          <ActionButton
            icon={<Play className="size-3.5" />}
            label="Resume"
            busy={busy === "resume"}
            disabled={busy !== null}
            onClick={() => void act("resume")}
          />
        ) : (
          <ActionButton
            icon={<Pause className="size-3.5" />}
            label="Pause"
            busy={busy === "pause"}
            disabled={busy !== null}
            onClick={() => void act("pause")}
          />
        )}
        <ActionButton
          icon={<Pencil className="size-3.5" />}
          label="Edit"
          disabled={busy !== null}
          onClick={onEdit}
        />
        <ActionButton
          icon={<Trash2 className="size-3.5" />}
          label={confirmingDelete ? "Confirm delete" : "Delete"}
          busy={busy === "delete"}
          disabled={busy !== null}
          danger
          onClick={() => {
            if (confirmingDelete) {
              void act("delete");
            } else {
              setConfirmingDelete(true);
            }
          }}
        />
        {confirmingDelete && busy === null && (
          <button
            type="button"
            onClick={() => setConfirmingDelete(false)}
            className="text-[12px] text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        )}
      </div>
    </li>
  );
}

function ActionButton({
  icon,
  label,
  onClick,
  title,
  busy = false,
  disabled = false,
  danger = false,
  accent = false,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  title?: string;
  busy?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** A suggestion worth noticing: "Make it free". */
  accent?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-lg border px-2 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
        danger
          ? "border-red-500/25 text-red-300 hover:bg-red-500/10"
          : accent
            ? "border-amber-500/30 text-amber-200 hover:bg-amber-500/10"
            : "border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground",
      )}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : icon}
      {label}
    </button>
  );
}

function Meta({
  icon,
  label,
  value,
}: {
  icon?: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {icon}
      <span className="text-muted-foreground/60">{label}:</span>
      <span className="text-foreground/80">{value}</span>
    </span>
  );
}

const STATE_STYLES: Record<CronState, string> = {
  scheduled: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/20",
  paused: "bg-amber-500/10 text-amber-300 ring-amber-500/20",
  completed: "bg-muted/40 text-muted-foreground ring-border",
  error: "bg-red-500/10 text-red-300 ring-red-500/20",
};

function StateBadge({ state, enabled }: { state: CronState; enabled: boolean }) {
  // A disabled job that the runtime still labels "scheduled" reads better as
  // "paused" to the user.
  const effective: CronState =
    !enabled && state === "scheduled" ? "paused" : state;
  return (
    <span
      className={cn(
        "shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide ring-1 ring-inset",
        STATE_STYLES[effective],
      )}
    >
      {effective}
    </span>
  );
}

// optimisticCronChange is the cache-side half of a job action, or null when
// the outcome is the server's to decide (run, edit).
function optimisticCronChange(
  label: string,
  jobId: string,
): ((jobs: CronJob[]) => CronJob[]) | null {
  switch (label) {
    case "pause":
      return (jobs) =>
        jobs.map((j) => (j.id === jobId ? { ...j, enabled: false, state: "paused" as CronState } : j));
    case "resume":
      return (jobs) =>
        jobs.map((j) => (j.id === jobId ? { ...j, enabled: true, state: "scheduled" as CronState } : j));
    case "delete":
      return (jobs) => jobs.filter((j) => j.id !== jobId);
    default:
      return null;
  }
}
