import type { Agent, AgentStatus } from '@/lib/types'
import { stateLabels } from '../../app/agentState'

type Of = Pick<Agent, 'status'>

export const agentStatusLabel = ({ status }: Of) => stateLabels[status === 'live' ? 'running' : status]

export const isTransitionalStatus = (status: AgentStatus) => ['provisioning', 'starting', 'restarting', 'stopping'].includes(status)

export const agentStatusDot = ({ status }: Of) =>
  isTransitionalStatus(status) ? 'bg-amber-400 animate-pulse' : status === 'failed' ? 'bg-red-400' : status === 'live' ? 'bg-emerald-400' : 'bg-zinc-500'

/** A new agent on its way up. Its row says so, and nothing offers to start it. */
export const isBootingAfterCreate = ({ status }: Of) => status === 'provisioning'
