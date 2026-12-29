import { agentActivity, useActivity, useStore, type Activity } from '../../../../app/store'

type SharedActivity = 'idle' | 'working' | 'needs_you'
const shared = (activity: Activity): SharedActivity => activity === 'needs-you' ? 'needs_you' : activity

export const useAgentActivity = (agent: string) => shared(useActivity(agent))

/** Nobody knows while the server is gone. */
export const useSessionActivity = (agent: string, key: string) => useStore((s): SharedActivity => {
  const chat = s.offline ? undefined : s.chats[agent]?.find(c => c.id === key)
  return chat?.needsYou ? 'needs_you' : chat?.running ? 'working' : 'idle'
})

export const useAnyAgentWorking = (agents: string[]) => useStore(s => !s.offline && agents.some(a => agentActivity(s.chats[a]) !== 'idle'))
