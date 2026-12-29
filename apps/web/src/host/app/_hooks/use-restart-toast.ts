import { useCallback } from 'react'
import { getState, restartAgent } from '../../../app/store'
import { toast } from '../../../ui/Toast'

/** An agent reads its files when it starts, so a save offers the restart. */
export const useRestartToast = (id: string) => useCallback((title: string) => {
  const { mode, agents, status } = getState(), agent = agents.find(a => a.id === id)
  if (!agent) return
  if (mode === 'replay') return void toast({ title, text: 'Changes to the sample last until its server stops.' })
  const running = status[id]?.connected
  toast({
    title, duration: 10_000,
    text: running ? `Restart ${agent.name} to apply the change.` : `This takes effect the next time ${agent.name} starts.`,
    action: running ? { label: 'Restart', onClick: () => restartAgent(agent) } : undefined,
  })
}, [id])
