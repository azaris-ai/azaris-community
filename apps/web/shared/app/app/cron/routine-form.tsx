"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";
import type { DeliveryLegs } from "@/lib/queries/routines";
import { PROMPT_LIMIT, updateRoutine } from "@/lib/routines-api";
import type { CronJob, RoutineChannel, RoutineDelivery } from "@/lib/types";
import { cn } from "@/lib/utils";
import { DeliveryPicker } from "./delivery-picker";
import { editableSchedule } from "./routine-schedule";

// RoutineForm edits an existing routine. Schedule is the free-form string the
// runtime parses ("every 30m", a cron expression, an ISO timestamp, or "2h" for a
// one-shot); validation errors come back from the runtime and are shown
// inline.
export function RoutineForm({
  agentId,
  job,
  delivery,
  deliveryEnabled,
  channels,
  onClose,
  onSaved,
}: {
  agentId: string;
  job: CronJob;
  /** Where the routine delivers now, if that is known. */
  delivery?: RoutineDelivery;
  /** Show the delivery picker. */
  deliveryEnabled: boolean;
  /** External channels connected right now. */
  channels: RoutineChannel[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(job.name ?? "");
  const [schedule, setSchedule] = useState(editableSchedule(job));
  const [prompt, setPrompt] = useState(job.prompt ?? "");
  // Delivery legs: Updates in the app (default on) and at most one external
  // channel. A routine the runtime delivers itself ("native") keeps that leg.
  const nativeLeg = delivery?.external === "native";
  const [legs, setLegs] = useState<DeliveryLegs>({
    azaris: delivery?.azaris ?? true,
    external: nativeLeg ? "" : delivery?.external ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  // The form opens above the list, which may be scrolled a long way down.
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    formRef.current?.scrollIntoView({ block: "nearest" });
    formRef.current?.focus({ preventScroll: true });
  }, []);
  const elsewhere =
    job.time_zone && job.time_zone !== Intl.DateTimeFormat().resolvedOptions().timeZone ? job.time_zone : null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const timing = schedule.trim();
    try {
      await updateRoutine(
        agentId,
        job,
        {
          name: name.trim(),
          prompt: prompt.trim(),
          // Saving the same schedule again would move the next run.
          schedule: timing === editableSchedule(job) ? undefined : timing,
        },
        deliveryEnabled ? legs : undefined,
      );
      onSaved();
    } catch (err) {
      setError(apiErrorMessage(err, "Couldn't save the routine."));
      setSaving(false);
    }
  };

  const field =
    "w-full rounded-lg border border-border bg-input/30 px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring";

  return (
    <form
      ref={formRef}
      tabIndex={-1}
      aria-label="Edit routine"
      onSubmit={(e) => void submit(e)}
      className="mb-6 space-y-3 rounded-xl border border-border bg-card/40 p-4 focus:outline-none"
    >
      <p className="text-[14px] font-medium text-foreground">Edit routine</p>
      <div>
        <label
          htmlFor={`${id}-name`}
          className="mb-1 block text-[12px] text-muted-foreground"
        >
          Name
        </label>
        <input
          id={`${id}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Morning briefing"
          required
          maxLength={200}
          className={field}
        />
      </div>
      <div>
        <label
          htmlFor={`${id}-schedule`}
          className="mb-1 block text-[12px] text-muted-foreground"
        >
          Schedule
        </label>
        <input
          id={`${id}-schedule`}
          aria-describedby={`${id}-schedule-help`}
          value={schedule}
          onChange={(e) => setSchedule(e.target.value)}
          placeholder="every 30m · 0 9 * * * · 2026-06-10T09:00"
          required
          className={cn(field, "font-mono")}
        />
        <p
          id={`${id}-schedule-help`}
          className="mt-1 text-[11px] text-muted-foreground/70"
        >
          “every 30m” repeats; a cron expression like “0 9 * * *” runs on the
          clock; “2h” or an ISO timestamp runs once.
          {elsewhere && ` Times are in ${elsewhere}.`}
        </p>
      </div>
      <div>
        <label
          htmlFor={`${id}-prompt`}
          className="mb-1 block text-[12px] text-muted-foreground"
        >
          Prompt
        </label>
        <textarea
          id={`${id}-prompt`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="What should the agent do when this fires?"
          rows={3}
          required={!job.no_agent && !job.skills?.length}
          maxLength={PROMPT_LIMIT}
          className={cn(field, "resize-y")}
        />
      </div>
      {deliveryEnabled && (
        <div role="group" aria-labelledby={`${id}-deliver`}>
          <p
            id={`${id}-deliver`}
            className="mb-1 block text-[12px] text-muted-foreground"
          >
            Deliver to
          </p>
          <DeliveryPicker
            legs={legs}
            onChange={setLegs}
            channels={channels}
            native={nativeLeg ? job.origin?.platform ?? "the channel" : undefined}
            hint="Connect a channel to also send it there."
          />
          {!legs.azaris && !legs.external && !nativeLeg && (
            <p className="mt-1 text-[11px] text-amber-300/80">
              Delivered nowhere: the routine runs silently and only its status
              shows here.
            </p>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
          {error}
        </div>
      )}
      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
        >
          {saving && <Loader2 className="size-3.5 animate-spin" />}
          Save changes
        </button>
      </div>
    </form>
  );
}
