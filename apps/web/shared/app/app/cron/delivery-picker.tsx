import { channelLabel, type DeliveryLegs } from "@/lib/queries/routines";
import type { RoutineChannel } from "@/lib/types";

/** Where a routine's results go: Updates, and at most one external channel. */
export function DeliveryPicker({
  legs,
  onChange,
  channels,
  native,
  hint,
}: {
  legs: DeliveryLegs;
  onChange: (legs: DeliveryLegs) => void;
  /** External channels connected right now. */
  channels: RoutineChannel[];
  /** The runtime delivers it itself, to this: the leg can't be changed here. */
  native?: string;
  /** Shown when no channel is connected. */
  hint?: string;
}) {
  // One that is no longer connected stays in the list, so saving keeps it.
  const missing = legs.external !== "" && !channels.some((c) => c.id === legs.external);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-foreground">
      <label className="inline-flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={legs.azaris}
          onChange={(e) => onChange({ ...legs, azaris: e.target.checked })}
          className="size-3.5 accent-primary"
        />
        Updates in Azaris
      </label>
      {native ? (
        <span className="text-muted-foreground">+ {native} where it was created</span>
      ) : channels.length > 0 || missing ? (
        <label className="inline-flex items-center gap-1.5">
          <span className="text-muted-foreground">Also send to</span>
          <select
            value={legs.external}
            onChange={(e) => onChange({ ...legs, external: e.target.value })}
            className="rounded-lg border border-border bg-input/30 px-2 py-1 text-[13px] text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
          >
            <option value="">nothing else</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            {missing && <option value={legs.external}>{channelLabel(legs.external)} (not connected)</option>}
          </select>
        </label>
      ) : (
        hint && <span className="text-muted-foreground/70">{hint}</span>
      )}
    </div>
  );
}
