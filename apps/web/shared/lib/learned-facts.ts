// What an agent learned about its owner from their conversations: the second
// column of the Memories page. In the hosted product that is Memory+, one
// list for all the owner's agents.

export type Conclusion = {
  id: string;
  content: string;
  created_at: string;
  agent_name: string;
  agent_id?: string;
  /** "shared" is what all the owner's agents read; "agent" is what only
   * agent_name knows. */
  scope?: "shared" | "agent";
  /** The same fact's copies elsewhere: Forget removes them too. */
  also_ids?: string[];
};

/** Every id Forget removes for one fact: it and its copies. */
export function forgetIds(c: Pick<Conclusion, "id" | "also_ids">): string[] {
  return [c.id, ...(c.also_ids ?? [])];
}

/** Who reads a fact, for its row: nothing when that is not known. */
export function scopeLabel(c: Pick<Conclusion, "scope" | "agent_name">): string {
  if (c.scope === "shared") return "All your agents";
  if (c.scope === "agent") return c.agent_name ? `Only ${c.agent_name}` : "Only this agent";
  return "";
}

/** The Forget question for a fact, by who reads it. */
export function forgetQuestion(c: Pick<Conclusion, "scope" | "agent_name">): string {
  if (c.scope === "agent") return c.agent_name ? `Remove for ${c.agent_name}?` : "Remove for this agent?";
  return "Remove for all your agents?";
}

export type LearnedState = {
  available: boolean;
  entitled: boolean;
  conclusions: Conclusion[];
  degraded?: boolean;
  /** The list was cut: these are the newest. */
  truncated?: boolean;
};
