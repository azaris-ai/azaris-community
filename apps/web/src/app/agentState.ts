import type { Agent, AgentStatus, Status } from '../api/types'
import { useStore } from './store'

export type AgentState = AgentStatus | 'offline'

export const stateLabels: Record<AgentState, string> = {
  running: 'Running', provisioning: 'Creating…', starting: 'Starting', restarting: 'Restarting', stopping: 'Stopping',
  stopped: 'Stopped', failed: 'Failed', idle: 'Idle', offline: 'Offline',
}

/** How an agent is, from its own status or, before it has one, from what its
 * connection says. */
export function agentState(agent: Agent, status: Status | undefined, offline: boolean): AgentState {
  if (offline || status?.problem) return 'offline'
  if (agent.status) return agent.status
  if (!status || status.connected || (status.managed && !status.configured)) return 'running'
  return status.managed ? 'starting' : 'offline'
}

/** Running is the normal state, so it goes unsaid: `quiet` is true. */
export function useAgentState(agent: Agent) {
  const state = useStore(s => agentState(agent, s.status[agent.id], s.offline))
  return { state, quiet: state === 'running', label: stateLabels[state] }
}
