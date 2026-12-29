import { queryOptions } from "@tanstack/react-query";

import { queryKeys } from "@/lib/query-keys";
import { inQueue, type ReviewItem, type ReviewListStatus } from "@/lib/review";
import {
  getReviewItem,
  getReviewRecipients,
  getReviewSummary,
  listReviewItems,
  listReviewWorkflows,
} from "@/lib/review-api";

// The Review tab's cache entries. The open
// list and the summary refetch on a timer because the agent adds items
// between visits; a single item polls faster only while the agent or the
// grace period is working on it.

export const reviewWorkflowsOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.reviewWorkflows(agentId),
    queryFn: () => listReviewWorkflows(agentId),
    staleTime: 60_000,
  });

export const reviewItemsOptions = (agentId: string, status: ReviewListStatus) =>
  queryOptions({
    queryKey: queryKeys.reviewItems(agentId, status),
    queryFn: () => listReviewItems(agentId, { status }),
    staleTime: 15_000,
    // While anything is sending, refresh fast so it moves from In queue to
    // Done as soon as it lands; otherwise every 30 s for new items.
    refetchInterval: (query) =>
      status !== "open" ? false : query.state.data?.some(inQueue) ? 3_000 : 30_000,
  });

/** True while the platform or the agent is still changing the item. */
export function itemInFlight(item: ReviewItem | undefined): boolean {
  return item?.status === "revising" || item?.status === "queued" || item?.status === "sending";
}

export const reviewItemOptions = (agentId: string, itemId: string) =>
  queryOptions({
    queryKey: queryKeys.reviewItem(agentId, itemId),
    queryFn: () => getReviewItem(agentId, itemId),
    staleTime: 5_000,
    refetchInterval: (query) => (itemInFlight(query.state.data) ? 3_000 : false),
  });

// Read from the source on the server each time: fetched when an item opens, never
// polled, and a failure isn't retried in a loop (Send stays safe: the
// server checks again).
export const reviewRecipientsOptions = (agentId: string, itemId: string, version: number) =>
  queryOptions({
    queryKey: queryKeys.reviewRecipients(agentId, itemId, version),
    queryFn: () => getReviewRecipients(agentId, itemId),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

export const reviewSummaryOptions = (agentId: string) =>
  queryOptions({
    queryKey: queryKeys.reviewSummary(agentId),
    queryFn: () => getReviewSummary(agentId),
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
