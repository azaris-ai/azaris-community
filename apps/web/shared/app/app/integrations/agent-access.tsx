"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Plus } from "lucide-react";

import { AgentAvatar } from "@/app/_components/shell2/agent-avatar";
import { useAppContext } from "@/app/_hooks/app-context";
import { ApiError } from "@/lib/api";
import {
  accountName,
  agentAllowed,
  applyAccessChange,
  isOpenToAll,
  isRestricted,
  mainAgentFirst,
  saveIntegrationAccess,
  type AccessChange,
  type IntegrationAccess,
} from "@/lib/integration-access";
import { mainAgentId } from "@/lib/main-agent";
import type { Agent } from "@/lib/types";
import { appsAdminOnlyNote, canManageApps } from "@/lib/workspace";
import { cn } from "@/lib/utils";
import type { ChannelRecord } from "./channel-card";

// "Who can use <app>" under an app's card: a switch
// per agent and one for agents made later, which stays on unless the owner
// turns it off, so switching one agent off never quietly withholds the app
// from the next agent they make. Shown only once there is someone to choose
// between (two or more agents). Agent settings › Apps & tools edits the same
// rule from the agent's side.

/** The small on/off switch both access editors use (the Settings pages'
 * switch, preferences-card.tsx). */
export function AccessSwitch({
  on,
  label,
  disabled,
  onChange,
}: {
  on: boolean;
  label: string;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60",
        on ? "border-primary/60 bg-primary" : "border-border bg-muted/60 hover:bg-muted",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 size-4.5 rounded-full bg-background shadow transition-[left]",
          on ? "left-[calc(100%-1.25rem)]" : "left-0.5",
        )}
      />
    </button>
  );
}

/** An agent's second line in an access list: Main, or another agent's badge. */
export function agentRole(agent: Agent, mainId: string | null): string {
  if (agent.id === mainId) return "Main";
  return (agent.label ?? "").trim();
}

/** One shared connection's access, saved optimistically: the switch moves
 * at once, the save confirms it or puts it back with the reason. */
export function useAccessEditor(
  actingAgentId: string,
  record: ChannelRecord & { access: IntegrationAccess },
  onSaved: (access: IntegrationAccess) => void,
) {
  const [access, setAccess] = useState(record.access);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A refetch (another editor, another tab) wins over local state.
  useEffect(() => setAccess(record.access), [record.access]);

  /** Saves the change; true once the server has it. */
  async function change(next: AccessChange): Promise<boolean> {
    const before = access;
    setAccess(applyAccessChange(access, next));
    setSaving(true);
    setError(null);
    try {
      const saved = await saveIntegrationAccess(actingAgentId, record.slug || record.provider, next);
      setAccess({ ...before, ...saved });
      onSaved(saved);
      return true;
    } catch (err) {
      setAccess(before);
      setError(err instanceof ApiError || err instanceof Error ? err.message : "Couldn't save. Try again.");
      return false;
    } finally {
      setSaving(false);
    }
  }
  return { access, saving, error, change };
}

export function AgentAccessSection({
  name,
  actingAgentId,
  agents,
  records,
  onSaved,
}: {
  /** The app's name, as its card titles it. */
  name: string;
  actingAgentId: string;
  agents: Agent[];
  /** The card's connected shared rows: one per account. */
  records: (ChannelRecord & { access: IntegrationAccess })[];
  onSaved: () => void;
}) {
  const { me } = useAppContext();
  const readOnly = !canManageApps(me?.workspace);
  if (records.length === 0) return null;
  // Nothing to choose between with one agent, unless a choice already
  // narrowed this app: then it must stay reachable to undo.
  if (agents.length < 2 && !records.some((r) => isRestricted(r.access, agents))) return null;
  const ordered = mainAgentFirst(agents);
  return (
    <section aria-labelledby="agent-access-title" className="-mx-6 mt-6 border-t border-border px-6 pt-5">
      <h4 id="agent-access-title" className="text-[15px] font-semibold text-foreground">
        Who can use {name}
      </h4>
      <p className="mt-0.5 text-[13px] text-muted-foreground">
        {readOnly
          ? appsAdminOnlyNote(me?.workspace)
          : `An agent you switch off can no longer use ${name}. It stays connected for the others.`}
      </p>
      {records.map((record) => (
        <AccountAccess
          key={record.slug || record.provider}
          name={name}
          heading={records.length > 1 ? accountName(record) : null}
          actingAgentId={actingAgentId}
          agents={ordered}
          record={record}
          readOnly={readOnly}
          onSaved={onSaved}
        />
      ))}
    </section>
  );
}

function AccountAccess({
  name,
  heading,
  actingAgentId,
  agents,
  record,
  readOnly,
  onSaved,
}: {
  name: string;
  heading: string | null;
  actingAgentId: string;
  agents: Agent[];
  record: ChannelRecord & { access: IntegrationAccess };
  /** A team member: sees who can use the app, changes nothing. */
  readOnly: boolean;
  onSaved: () => void;
}) {
  const { access, saving, error, change } = useAccessEditor(actingAgentId, record, onSaved);
  const nobody = agents.every((a) => !agentAllowed(access, a.id));
  const mainId = mainAgentId(agents);
  // A long list that says "everyone" in every row reads as noise: with more
  // than three agents and nothing narrowed, one line says it, and Choose
  // agents opens the switches. A narrowed app always shows them.
  const [expanded, setExpanded] = useState(false);
  const open = isOpenToAll(access, agents);
  if (open && agents.length > 3 && !expanded) {
    return (
      <div className="mt-3">
        {heading && <p className="mb-1.5 truncate text-[12.5px] font-medium text-muted-foreground">{heading}</p>}
        <div className="flex items-center gap-3 rounded-xl border border-border bg-card/40 px-3.5 py-2.5">
          <span aria-hidden="true" className="flex shrink-0">
            {agents.slice(0, 5).map((agent, i) => (
              <AgentAvatar
                key={agent.id}
                agent={agent}
                className={cn("h-7 w-7 rounded-[9px] ring-2 ring-card", i > 0 && "-ml-2")}
                textClassName="text-[11px]"
              />
            ))}
          </span>
          <span className="min-w-0 flex-1 text-[13px] text-muted-foreground">
            <span className="font-medium text-foreground">All {agents.length} agents</span> and agents you add later
          </span>
          <button
            type="button"
            onClick={() => setExpanded(true)}
            aria-expanded={false}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-border px-2.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted/40"
          >
            Choose agents
            <ChevronDown className="size-3.5" />
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="mt-3">
      {heading && <p className="mb-1.5 truncate text-[12.5px] font-medium text-muted-foreground">{heading}</p>}
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card/40">
        {agents.map((agent) => {
          const on = agentAllowed(access, agent.id);
          const role = agentRole(agent, mainId);
          return (
            <li key={agent.id} className="flex items-center gap-3 px-3.5 py-2.5">
              <AgentAvatar
                agent={agent}
                className={cn("h-8 w-8 rounded-[10px] transition-opacity", !on && "opacity-50")}
                textClassName="text-[13px]"
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14px] font-medium text-foreground">{agent.name}</span>
                {role && <span className="block truncate text-[12.5px] text-muted-foreground">{role}</span>}
              </span>
              <AccessSwitch
                on={on}
                label={`${name} for ${agent.name}`}
                disabled={saving || readOnly}
                onChange={(next) => void change({ agents: { [agent.id]: next } })}
              />
            </li>
          );
        })}
        <li className="flex items-center gap-3 bg-muted/10 px-3.5 py-2.5">
          <span
            aria-hidden="true"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border-[1.5px] border-dashed border-border text-muted-foreground"
          >
            <Plus className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-foreground">Agents you add later</span>
            <span className="block text-[12.5px] text-muted-foreground">
              {access.new_agents
                ? `Get ${name} as soon as you create them.`
                : `Won't get ${name} until you switch them on here.`}
            </span>
          </span>
          <AccessSwitch
            on={access.new_agents}
            label={`${name} for agents you add later`}
            disabled={saving || readOnly}
            onChange={(next) => void change({ new_agents: next })}
          />
        </li>
      </ul>
      {nobody && (
        <p className="mt-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2 text-[12.5px] text-muted-foreground">
          No agent can use {name} now. It stays connected, so you can switch one back on anytime.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}
