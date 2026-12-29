import { queryOptions } from "@tanstack/react-query";

import { api } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import type { ChatSessionSummary } from "@/lib/types";

/** The agent's conversations, with the model and effort each one chose. */
export function sessionsOptions(agentId: string) {
  return queryOptions({
    queryKey: queryKeys.sessions(agentId),
    queryFn: async () => {
      const res = await api<{ sessions: ChatSessionSummary[] }>(`/api/agents/${encodeURIComponent(agentId)}/sessions`);
      return res.sessions ?? [];
    },
    staleTime: 10_000,
  });
}
