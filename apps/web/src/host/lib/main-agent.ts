import type { Agent } from '@/lib/types'

/** The first agent. It is always there. */
export const mainAgentId = (agents: Pick<Agent, 'id'>[]) => agents.find(a => a.id === 'default')?.id ?? null

/** The badge beside an agent's name: "Main" once there are others, or the
 * label it was given. */
export const agentBadge = (agent: Pick<Agent, 'id' | 'label'>, agents: Pick<Agent, 'id'>[]) =>
  agent.id === mainAgentId(agents) ? agents.length > 1 ? 'Main' : null : agent.label?.trim() || null
