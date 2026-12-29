import { queryOptions } from "@tanstack/react-query";

import { queryKeys } from "@/lib/query-keys";
import { loadRoutineDeliveries } from "@/lib/routines-api";
import type { CronJob, RoutineChannel, RoutineDelivery } from "@/lib/types";

// Where each routine delivers: the Updates conversation in the app and/or one
// external channel. A routine the runtime delivers itself, to the
// conversation it was created in, has "native" as its external leg.

export const routinesOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.routines(agentId),
    queryFn: () => loadRoutineDeliveries(agentId),
    staleTime: 15_000,
  });

const CHANNEL_LABELS: Record<string, string> = {
  slack: "Slack",
  imessage: "iMessage",
  telegram: "Telegram",
};

/** A channel's name. One that is no longer connected still has one. */
export function channelLabel(id: string, channels: RoutineChannel[] = []): string {
  return channels.find((c) => c.id === id)?.name ?? CHANNEL_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

export interface DeliveryLegs {
  azaris: boolean;
  /** "" = no external leg. */
  external: string;
}

/** What the runtime itself would do with the job: its deliver target, or the
 * conversation it was created from. */
export function hermesDeliverLabel(job: CronJob): string {
  const target = job.deliver ?? "";
  if (target === "origin" && job.origin?.platform) {
    return job.origin.chat_name
      ? `${job.origin.platform} · ${job.origin.chat_name}`
      : job.origin.platform;
  }
  return target || "local";
}

/** "Updates", "Updates + Slack", "iMessage", "Updates + slack · #general
 * (where it was created)", or "nowhere (silent)". */
export function deliveryLabel(d: RoutineDelivery | undefined, job: CronJob, channels?: RoutineChannel[]): string {
  if (!d) return hermesDeliverLabel(job);
  const parts: string[] = [];
  if (d.azaris) parts.push("Updates");
  if (d.external === "native") {
    const origin = job.origin?.platform
      ? `${job.origin.platform}${job.origin.chat_name ? ` · ${job.origin.chat_name}` : ""}`
      : "";
    parts.push(origin ? `${origin} (where it was created)` : "where it was created");
  } else if (d.external) {
    parts.push(channelLabel(d.external, channels));
  }
  return parts.length > 0 ? parts.join(" + ") : "nowhere (silent)";
}
