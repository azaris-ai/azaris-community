// Per-agent access to the account's shared connections. The list
// endpoint (GET /api/agents/{id}/integrations) puts `access` on every shared
// connection: the owner's current agents that may use it, and whether agents
// made later will. Channels have none: they belong to one agent already. Both editors (an app's "Who can use it" list and Agent
// settings › Apps & tools) save through saveIntegrationAccess.

import type { ChannelRecord } from "@/app/app/integrations/channel-card";
import { api } from "@/lib/api";
import { mainAgentId } from "@/lib/main-agent";
import { isGoogleWorkspaceRecord } from "@/lib/integrations-cache";
import { opensGoogleWorkspace } from "@/lib/tile-search";

export interface IntegrationAccess {
  new_agents: boolean;
  agent_ids: string[];
  /** The card the connection sits behind, and its name (the server's
   * catalog, so the agent's Apps & tools list names it as the grid does). */
  tile?: string;
  name?: string;
}

/** The fields an access list needs from an agent. */
export interface AccessAgent {
  id: string;
  name: string;
}

/** A shared connection that is connected: the rows access applies to. */
export function isSharedConnection(record: ChannelRecord): record is ChannelRecord & { access: IntegrationAccess } {
  return Boolean(record.access) && record.status === "connected";
}

/** The card a connection sits behind: every Google account behind Google
 * Workspace, every mailbox behind Email, every sub-account behind
 * GoHighLevel, a numbered slot (notion-2) behind its base. */
export function tileIdForRecord(record: ChannelRecord): string {
  const slug = record.slug || record.provider;
  if (isGoogleWorkspaceRecord(record)) return "google_workspace";
  if (record.provider === "email") return "email";
  if (record.provider === "gohighlevel" || record.provider === "highlevel") return "gohighlevel";
  return slug.replace(/-\d+$/, "");
}

/** The connected shared rows behind one card, in a stable order. */
export function sharedRecordsForTile(tileId: string, rows: ChannelRecord[]) {
  const google = opensGoogleWorkspace(tileId);
  return rows
    .filter(isSharedConnection)
    .filter((r) => (google ? isGoogleWorkspaceRecord(r) : tileIdForRecord(r) === tileId))
    .sort((a, b) => (a.slug || a.provider).localeCompare(b.slug || b.provider));
}

/** Whether the agent may use the connection. */
export function agentAllowed(access: IntegrationAccess, agentId: string) {
  return access.agent_ids.includes(agentId);
}

/** The allowed agents, in the account's agent order. */
export function allowedAgents<A extends AccessAgent>(access: IntegrationAccess, agents: A[]): A[] {
  return agents.filter((a) => agentAllowed(access, a.id));
}

/** Whether the connection is narrowed at all: some current agent is off,
 * or agents made later won't get it. */
export function isRestricted(access: IntegrationAccess, agents: AccessAgent[]) {
  return !access.new_agents || agents.some((a) => !agentAllowed(access, a.id));
}

/** A card's second line when some of today's agents can't use it ("Ava
 * only", "2 of 3 agents", "No agents"); null when all of them can. */
export function accessLine(access: IntegrationAccess, agents: AccessAgent[]): string | null {
  const allowed = allowedAgents(access, agents);
  if (allowed.length === agents.length) return null;
  if (allowed.length === 0) return "No agents";
  if (allowed.length === 1) return `${allowed[0].name} only`;
  return `${allowed.length} of ${agents.length} agents`;
}

/** The account a row is for, when one card holds several (the Google
 * accounts, mailboxes, sub-accounts): its label, else its sign-in. A custom
 * MCP server has no label to set; its host is what tells two apart. */
export function accountLabel(record: ChannelRecord): string {
  const label = record.config?.account_label;
  // An account named by its service, not a sign-in: a custom server's host,
  // a Motive fleet's company, a WooCommerce store's site title.
  const host = record.provider === "custom_mcp" ? record.config?.server_name : record.provider === "motive" ? record.config?.company_name : record.provider === "woocommerce" ? record.config?.store_name : undefined;
  const own = typeof label === "string" && label.trim() ? label.trim() : typeof host === "string" ? host.trim() : "";
  const account = (record.oauth_account ?? "").trim();
  if (own && account && own.toLowerCase() !== account.toLowerCase()) return `${own} · ${account}`;
  return own || account;
}

/** accountLabel, or a name for an account that has neither label nor
 * sign-in: "Google account" as the Google card calls it, else its slot
 * ("Account 2" for notion-2). Never the slug. */
export function accountName(record: ChannelRecord): string {
  const own = accountLabel(record);
  if (own) return own;
  if (isGoogleWorkspaceRecord(record)) return "Google account";
  const slot = (record.slug || record.provider).match(/-(\d+)$/);
  return `Account ${slot ? slot[1] : "1"}`;
}

/** The main agent first, then the rest in the account's order: the one the
 * owner thinks of first leads the list. */
export function mainAgentFirst<A extends { id: string; host_agent_id?: string; created_at?: string }>(agents: A[]): A[] {
  const main = mainAgentId(agents);
  return [...agents.filter((a) => a.id === main), ...agents.filter((a) => a.id !== main)];
}

/** Every one of today's agents can use it, and agents made later will. */
export function isOpenToAll(access: IntegrationAccess, agents: AccessAgent[]): boolean {
  return !isRestricted(access, agents);
}

export interface AccessChange {
  agents?: Record<string, boolean>;
  new_agents?: boolean;
}

/** Saves an access change; the server restages just the agents it flips. */
export async function saveIntegrationAccess(agentId: string, slug: string, change: AccessChange) {
  const res = await api<{ access: IntegrationAccess }>(
    `/api/agents/${encodeURIComponent(agentId)}/integrations/${encodeURIComponent(slug)}/access`,
    { method: "PUT", body: JSON.stringify(change) },
  );
  return res.access;
}

/** The access a change will leave, applied locally so a switch moves the
 * moment it's pressed (the save confirms or rolls it back). */
export function applyAccessChange(access: IntegrationAccess, change: AccessChange): IntegrationAccess {
  const ids = new Set(access.agent_ids);
  for (const [id, on] of Object.entries(change.agents ?? {})) {
    if (on) ids.add(id);
    else ids.delete(id);
  }
  return { ...access, new_agents: change.new_agents ?? access.new_agents, agent_ids: [...ids].sort() };
}

/** Whether any shared connection is narrowed for this account: the access
 * editors stay on screen while one is, even with a single agent left (an
 * agent switched off whose allowed sibling was deleted must be able to get
 * it back). */
export function hasRestrictedAccess(rows: ChannelRecord[] | undefined, agents: AccessAgent[]): boolean {
  return (rows ?? []).some((r) => isSharedConnection(r) && isRestricted(r.access, agents));
}
