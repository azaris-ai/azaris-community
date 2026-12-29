import type { ChatSessionSummary } from '@/lib/types'
import type { ChatSummary } from '../../../api/types'
import { useClock } from '../../../app/clock'
import { changeChat, latestChat, listedChats, loadChats, removeChat, sortChats, unreadCount, useChats, useStore, useUnread } from '../../../app/store'
import { chatSession } from '../../lib/chat-session'

export const sessionLabel = (s: Pick<ChatSessionSummary, 'title'>) => s.title.trim() || 'New chat'

/** The sidebar's two lists, made once for each list the store has. */
const lists = new WeakMap<ChatSummary[], Record<'open' | 'archived', ChatSessionSummary[]>>()
function listsOf(chats: ChatSummary[]) {
  let made = lists.get(chats)
  if (!made) {
    const all = sortChats(listedChats(chats)).map(chatSession)
    lists.set(chats, made = { open: all.filter(s => !s.archived), archived: all.filter(s => s.archived) })
  }
  return made
}

export function useChatSessions(agent: string) {
  useClock()
  const chats = useChats(agent)
  const failed = useStore(s => !s.chats[agent] && !!s.chatsFailed[agent])
  return {
    /** Null until they are here. */
    sessions: chats ? listsOf(chats).open : null,
    failed,
    retry: () => void loadChats(agent),
    renameSession: (s: ChatSessionSummary, title: string) => changeChat(agent, s.id, { title }),
    togglePin: (s: ChatSessionSummary) => changeChat(agent, s.id, { pinned: !s.pinned }),
    archiveSession: (s: ChatSessionSummary) => changeChat(agent, s.id, { archived: true }),
    unarchiveSession: (s: ChatSessionSummary) => changeChat(agent, s.id, { archived: false }),
    deleteSession: (s: ChatSessionSummary) => removeChat(agent, s.id),
  }
}

export function useArchivedSessions(agent: string) {
  const chats = useChats(agent)
  return chats ? listsOf(chats).archived : null
}

/** One conversation, on a list or not. Null for one without a first message. */
export function useSession(agent: string, key: string) {
  const chat = useStore(s => s.chats[agent]?.find(c => c.id === key))
  return chat ? chatSession(chat) : null
}

export function useLastSession(agent: string) {
  useClock()
  const chat = useStore(s => latestChat(s.chats[agent]))
  return chat ? chatSession(chat) : null
}

export const useUnreadTotal = useUnread
export const useUnreadTotals = (agents: string[]) => useStore(s => agents.reduce((sum, a) => sum + unreadCount(s.chats[a]), 0))
