import { useEffect } from 'react'
import type { ChatSummary } from '../api/types'
import { chatSession, newChatDraft } from './conversation'
import { useNarrow } from './useNarrow'
import { isChatPage } from './pages'
import { chatPath, getRoute, navigate, useRoute, type PhoneScreen } from './router'
import { changeChat, findChat, getState, latestChat, setActive, useAgent, useStore } from './store'

// Which chat is open, and how to open another one.

/** The chat an agent shows before it has any. It is only an address until the
 * first message. */
const blanks = new Map<string, string>()

function blankId(agent: string) {
  const { agent: here, session } = getRoute()
  // After a reload, the new chat with something typed in it is still the one.
  let id = blanks.get(agent) ?? (here === agent && session && newChatDraft(session) ? session : undefined)
  // Once something was sent in it, it is a chat like any other.
  if (!id || findChat(agent, id)) blanks.set(agent, id = crypto.randomUUID())
  chatSession(agent, id, true)
  return id
}

// The Chat tab comes back to the chat that was open: in this tab, or else in
// the last one that had the agent open.
const lastKey = 'azaris.community.chat.'
const last = new Map<string, string>()

function rememberChat(agent: string, id: string) {
  if (last.get(agent) === id) return
  last.set(agent, id)
  try { localStorage.setItem(lastKey + agent, id) } catch { /* This tab only. */ }
}

function rememberedChat(agent: string, chats: ChatSummary[]) {
  let id = last.get(agent) ?? null
  try { id ??= localStorage.getItem(lastKey + agent) } catch { /* As above. */ }
  return id && (chats.some(c => c.id === id) || blanks.get(agent) === id || newChatDraft(id)) ? id : undefined
}

export function forgetOpenChatsForTests() {
  last.clear()
  blanks.clear()
}

const go = (agent: string, session: string | undefined, options?: Parameters<typeof navigate>[1], page?: 'chat' | 'speak') => {
  setActive(agent)
  navigate(chatPath(agent, session, page), { phone: 'workspace', ...options })
}
/** What is done to a chat in Speak stays there. */
const view = () => getRoute().page === 'speak' ? 'speak' : 'chat'

export const openChat = (agent: string, chat: string) => go(agent, chat)

/** A new chat, with something already typed when `draft` is given. */
export function startChat(agent: string, draft?: string, options?: Parameters<typeof navigate>[1]) {
  const id = draft ? crypto.randomUUID() : blankId(agent)
  if (draft) chatSession(agent, id, true).saveDraft(draft)
  go(agent, id, options, view())
  return id
}

/** Open an agent on its newest chat. One whose chat is already on screen
 * keeps the chat it has open. */
export function openAgent(agent: string, phone: PhoneScreen = 'workspace') {
  const { page, agent: here, session } = getRoute()
  go(agent, page === 'chat' && here === agent ? session : latestChat(getState().chats[agent])?.id, { phone })
}

/** After the open chat was archived or deleted: a new chat takes its place. */
export function leaveChat(agent: string, chat: string) {
  const { page, agent: here, session } = getRoute()
  if (isChatPage(page) && here === agent && session === chat) {
    navigate(chatPath(agent, blankId(agent), page), { replace: true })
  }
}

/** The open chat, or no `id` while the agent's list is still on its way. */
export function useOpenChat() {
  const route = useRoute()
  const agent = useAgent().id
  const usual = useStore(s => { const chats = s.chats[agent]; return chats && (rememberedChat(agent, chats) ?? latestChat(chats)?.id ?? '') })
  const open = isChatPage(route.page)
  const session = open && route.agent === agent ? route.session : undefined
  const id = session ?? (usual === undefined ? undefined : usual || blankId(agent))
  // Name the open chat in the address, so a reload and a copied link agree.
  useEffect(() => {
    if (session) rememberChat(agent, session)
    else if (open && id && !route.starts) navigate(chatPath(agent, id, route.page), { replace: true })
  }, [route.page, route.starts, agent, id, session])
  return { agent, id }
}

/** Whether the chat itself is on screen, not a page or a phone list. */
export function useChatOnScreen() {
  const { page, phone } = useRoute()
  const narrow = useNarrow()
  return page === 'speak' || (page === 'chat' && (!narrow || phone === 'workspace'))
}

/** Mark the open chat read as its replies land, while someone is looking. */
export function useReadOpenChat() {
  const { agent, id } = useOpenChat()
  const visible = useChatOnScreen()
  const unread = useStore(s => !!s.chats[agent]?.find(c => c.id === id)?.unread)
  useEffect(() => {
    if (!visible || !unread || !id) return
    const read = () => {
      if (!document.hidden && document.hasFocus()) void changeChat(agent, id, { read: true })
    }
    read()
    window.addEventListener('focus', read)
    document.addEventListener('visibilitychange', read)
    return () => {
      window.removeEventListener('focus', read)
      document.removeEventListener('visibilitychange', read)
    }
  }, [visible, unread, agent, id])
}
