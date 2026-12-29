// The sidebar's order and sections, shared with the phone's list so the two
// never disagree about where an agent sits.

/** The agents matching the search, in the stored manual order; agents the order doesn't know sort after, in server order. */
export function orderVisibleAgents<A extends { id: string; name: string }>(
  agents: A[],
  query: string,
  order: string[] | undefined,
): A[] {
  const q = query.trim().toLowerCase();
  const matched = q ? agents.filter((a) => a.name.toLowerCase().includes(q)) : agents;
  const known = order ?? [];
  const idx = new Map(known.map((id, i) => [id, i]));
  return matched
    .map((a, i) => ({ a, key: idx.get(a.id) ?? known.length + i }))
    .sort((x, y) => x.key - y.key)
    .map((x) => x.a);
}

/** Agents by section id; null holds the unassigned (and anything assigned
 * to a section that no longer exists). Order within a group is preserved. */
export function groupBySection<A extends { id: string }>(
  visible: A[],
  sectionIds: ReadonlySet<string>,
  assignments: Record<string, string>,
): Map<string | null, A[]> {
  const by = new Map<string | null, A[]>();
  for (const a of visible) {
    const id = assignments[a.id];
    const key = id && sectionIds.has(id) ? id : null;
    by.set(key, [...(by.get(key) ?? []), a]);
  }
  return by;
}
