import { leaveChat, openAgent, openChat, startChat, useOpenChat } from '../../../../app/openChat'

/** Opening, starting and leaving an agent's conversations. */
export function useConversationControls(agent: string) {
  const open = useOpenChat()
  return {
    /** The open conversation, or '' for an agent that isn't the open one. */
    activeKey: open.agent === agent ? open.id ?? '' : '',
    select: (key: string) => openChat(agent, key),
    startNew: () => { startChat(agent) },
    /** One is about to be archived or deleted. The chat must not stay on it. */
    remove: (key: string) => leaveChat(agent, key),
  }
}

/** Open one conversation of any agent. */
export const useOpenConversation = () => openChat

/** Open an agent on its latest conversation, or on a new one. */
export const useOpenAgent = () => openLatest
async function openLatest(agent: string, { fresh }: { fresh?: boolean } = {}) {
  if (fresh) startChat(agent)
  else openAgent(agent)
}
