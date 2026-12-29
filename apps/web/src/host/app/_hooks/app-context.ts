import { useMemo } from 'react'
import type { Agent, MePlan } from '@/lib/types'
import type { Agent as OwnAgent } from '../../../api/types'
import { agentState } from '../../../app/agentState'
import { setActive, useAgent, useAgents, useStore } from '../../../app/store'
import { sharedAgent } from '../../../screens/conversation/sharedAgent'

/** The hosted product's account, with its team and its plan. There is none here. */
export const useOptionalAppContext = (): { me?: { plan?: MePlan } } | null => null

/** An agent stays the same object until something about it changes, so its
 * rows don't draw again for nothing. */
const known = new WeakMap<OwnAgent, Agent>()
function hostAgent(own: OwnAgent, status: Agent['status']) {
  let agent = known.get(own)
  if (agent?.status !== status) known.set(own, agent = { ...sharedAgent(own), label: own.label, status })
  return agent
}

function useSharedAgents() {
  const own = useAgents(), statuses = useStore(s => s.status), offline = useStore(s => s.offline)
  return useMemo(() => own.map(a => {
    const state = agentState(a, statuses[a.id], offline)
    return hostAgent(a, state === 'running' ? 'live' : state)
  }), [own, statuses, offline])
}

/** The agents and which one is open. The frame only draws once they are here. */
export function useAppContext() {
  const agents = useSharedAgents(), activeAgentId: string | null = useAgent()?.id ?? null
  return { agents, activeAgentId, loading: false, setActiveAgentId: setActive, me: undefined as { workspace?: unknown } | undefined }
}

export function useCurrentAgent() {
  const { agents, activeAgentId: agentId } = useAppContext()
  return { agents, agentId, agent: agents.find(a => a.id === agentId) ?? null }
}
