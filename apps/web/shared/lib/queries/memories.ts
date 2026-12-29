import { queryOptions } from "@tanstack/react-query";

import type { LearnedState } from "@/lib/learned-facts";
import { listLearningEvents, loadLearned, loadMemories } from "@/lib/memory-api";
import { queryKeys } from "@/lib/query-keys";
import type { LearningEvent } from "@/lib/types";

// The Memories page's three stores: the changes the agent made, its notebook,
// and what was learned from the conversations. Each is its own entry so a page revisit paints all
// three from cache and revalidates them together.

/** Newest first. Module-level so the select keeps a stable identity. */
export function newestEventsFirst(list: LearningEvent[]): LearningEvent[] {
  return [...list].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

export const learningEventsOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.learningEvents(agentId),
    queryFn: () => listLearningEvents(agentId),
    staleTime: 30_000,
  });

export const memoriesOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.memories(agentId),
    queryFn: () => loadMemories(agentId),
    staleTime: 30_000,
  });

// A blip here must not put an error over memories that loaded: the query
// resolves to null and the column simply stays hidden, as before.
export const learnedOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.learned(agentId),
    queryFn: async (): Promise<LearnedState | null> => {
      try {
        return await loadLearned(agentId);
      } catch {
        return null;
      }
    },
    staleTime: 30_000,
    retry: false,
  });
