import type { ReviewListStatus } from "./review";

// Query keys for the shared cache. Every agent-scoped key starts with
// ["agent", id], so one agent's data can be dropped or read again at once and
// a switch to another agent can never be served the previous one's.

export const queryKeys = {
  agent: (agentId: string) => ["agent", agentId] as const,
  providerModels: (agentId: string) => ["agent", agentId, "provider-models"] as const,
  files: (agentId: string) => ["agent", agentId, "files"] as const,
  fileContent: (agentId: string, path: string) => ["agent", agentId, "file", path] as const,
  fileRevisions: (agentId: string, path: string) => ["agent", agentId, "revisions", path] as const,
  /** What is on the agent's computer right now (the Files Live view). */
  runtimeFiles: (agentId: string) => ["agent", agentId, "runtime-files"] as const,
  runtimeFile: (agentId: string, path: string) => ["agent", agentId, "runtime-file", path] as const,
  outputs: (agentId: string) => ["agent", agentId, "outputs"] as const,
  sessions: (agentId: string) => ["agent", agentId, "sessions"] as const,
  /** The Routines page: the routines, their last week, where each delivers. */
  crons: (agentId: string) => ["agent", agentId, "crons"] as const,
  cronUsage: (agentId: string) => ["agent", agentId, "cron-usage"] as const,
  routines: (agentId: string) => ["agent", agentId, "routines"] as const,
  /** The Memories page: what the agent changed, its notebook, what was learned. */
  learningEvents: (agentId: string) => ["agent", agentId, "learning-events"] as const,
  memories: (agentId: string) => ["agent", agentId, "memories"] as const,
  learned: (agentId: string) => ["agent", agentId, "learned"] as const,
  /** The review queue: the agent's workflows, its lists, one open item. */
  reviewWorkflows: (agentId: string) => ["agent", agentId, "review", "workflows"] as const,
  reviewItems: (agentId: string, status: ReviewListStatus) => ["agent", agentId, "review", "items", status] as const,
  reviewItem: (agentId: string, itemId: string) => ["agent", agentId, "review", "item", itemId] as const,
  reviewSummary: (agentId: string) => ["agent", agentId, "review", "summary"] as const,
  reviewRecipients: (agentId: string, itemId: string, version: number) =>
    ["agent", agentId, "review", "recipients", itemId, version] as const,
  /** Every review entry of an agent; the prefix to invalidate after a decision. */
  reviewAll: (agentId: string) => ["agent", agentId, "review"] as const,
};

/** Matches every agent's copy of one resource, e.g. every Files tree. */
export function isAgentResource(queryKey: readonly unknown[], resource: string): boolean {
  return queryKey[0] === "agent" && queryKey[2] === resource;
}
