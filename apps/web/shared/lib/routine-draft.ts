import { channelLabel } from "@/lib/queries/routines";

// Plain-words routines (the Routines page's box). The agent drafts the
// routine in one turn; the page previews the draft and, once the owner
// confirms, creates exactly that.

export interface RoutineDraft {
  name: string;
  /** The schedule as the runtime reads it; sent back verbatim on create. */
  schedule: string;
  /** The zone its times are in, where the app keeps one per routine. */
  time_zone?: string;
  /** When it runs, in the agent's plain words. */
  when: string;
  /** What it will do each run, to the owner. */
  summary: string;
  /** The standing instructions the agent wakes up to. */
  prompt: string;
  /** "azaris" (Updates), a channel's id, or "" (nowhere but this page). */
  channel: string;
  /** What it looks at first, so that the agent wakes only when needed. */
  check?: { kind: string; target: string } | null;
  /** Something the owner must connect or set up first. */
  needs?: string;
}

/** One answer to a draft request. */
export interface RoutineDraftResult {
  draft_id?: string;
  draft?: RoutineDraft;
  /** The agent needs an answer before it can draft. */
  question?: string;
  /** The agent made the job itself during the draft: show it, make no other. */
  created?: { id: string; name: string };
  error?: string;
  /** What the agent said, when it replied but not in a usable form. */
  reply?: string;
}

/** Where a draft's results go, when the page has no picker to show: the
 * agent itself messages the owner there. */
export function draftChannelLabel(channel: string): string {
  if (!channel || channel === "azaris") return "Here, on the Routines page";
  return channelLabel(channel);
}
