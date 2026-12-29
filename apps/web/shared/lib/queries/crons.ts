import { queryOptions } from "@tanstack/react-query";

import { queryKeys } from "@/lib/query-keys";
import { loadRoutineUsage, loadRoutines } from "@/lib/routines-api";

// An agent's routines. 15s fresh; the page's Refresh button and every change
// read them again.
export const cronsOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.crons(agentId),
    queryFn: () => loadRoutines(agentId),
    staleTime: 15_000,
  });

// What each routine cost over the last week. This can be a slow read: the
// page lists the routines first and adds each cost line when this lands. A
// stopped machine or a failed read answers available=false, never an error
// the page has to show.
export const cronUsageOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.cronUsage(agentId),
    queryFn: () => loadRoutineUsage(agentId),
    staleTime: 60_000,
    retry: false,
  });
