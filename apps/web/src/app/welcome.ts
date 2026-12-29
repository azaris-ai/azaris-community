import { useEffect } from 'react'
import { post } from '../api/client'
import { chatSession } from './conversation'
import { useChatOnScreen, useOpenChat } from './openChat'
import { useAgent, useStatus, useStore } from './store'

// A new agent speaks first. Opening its first chat asks the server to let it;
// the server does so once, however many windows ask. If its greeting fails, for
// example because of a bad key, it is still new, and the next visit asks again.

const asked = new Set<string>()

/** `open` is false while the guided setup covers the chat. */
export function useWelcome(open: boolean) {
  const agent = useAgent()
  const { id } = useOpenChat()
  const status = useStatus()
  const visible = useChatOnScreen()
  const untouched = useStore(s => s.chats[agent.id]?.every(c => !c.preview && !c.running))
  const ready = open && !!agent.new && visible && !!untouched && !!status?.connected && status.configured
  useEffect(() => {
    if (!ready || !id || asked.has(agent.id)) return
    asked.add(agent.id)
    post<{ started: boolean }>('/api/chats/welcome', { id }, { agent: agent.id })
      // A failed greeting made way for this one.
      .then(({ started }) => { if (started) void chatSession(agent.id, id).load() })
      .catch(() => { asked.delete(agent.id) })
  }, [ready, agent.id, id])
  // A visit ends when the chat leaves the screen.
  useEffect(() => visible ? () => { asked.delete(agent.id) } : undefined, [visible, agent.id])
}

export const forgetWelcomesForTests = () => asked.clear()
