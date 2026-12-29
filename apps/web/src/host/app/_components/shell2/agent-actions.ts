import type { Agent } from '@/lib/types'
import { getState, renameAgent, restartAgent, useStore } from '../../../../app/store'

const down = ['stopped', 'failed', 'idle']

/** What the owner can do to an agent here. An action that is missing isn't
 * offered. */
export function useAgentActions({ id, status }: Agent) {
  const managed = useStore(s => s.mode === 'managed')
  const own = () => getState().agents.find(a => a.id === id)
  const power = (action?: 'start') => async () => { const agent = own(); if (agent) await restartAgent(agent, action) }
  return {
    rename(name: string) { const agent = own(); if (agent) renameAgent(agent, name) },
    restart: managed ? power() : undefined,
    start: down.includes(status) ? power('start') : undefined,
    /** The first agent stays. */
    canDelete: id !== 'default',
  }
}
