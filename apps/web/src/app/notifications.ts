import { useEffect } from 'react'
import type { Agent, ChatSummary, LiveEvent } from '../api/types'
import { toast } from '../ui/Toast'
import { desktop } from './desktop'
import { markdownToPlain } from '@/lib/markdown-plain'
import { openChat } from './openChat'
import { chosen, enabled, setEnabled } from './preferences'
import { isNarrow } from './useNarrow'
import { getRoute, navigate, pagePath } from './router'
import { getState, onLive, setActive } from './store'

// Tell the owner about a reply, an update or a question that waits for them,
// unless they are looking at it. The Azaris app shows them itself, so a click
// can bring back a window that was closed.

const offered = 'azaris.community.notificationsOffered'
const repeat = 15_000
const announced = new Map<string, number>()
/** News that arrives together is one notification. */
const waiting = new Map<string, { chat: ChatSummary; more: number; timer: ReturnType<typeof setTimeout> }>()

const supported = () => typeof Notification !== 'undefined'
export const notificationsOn = () => (desktop() || (supported() && Notification.permission === 'granted')) && enabled('notifications')

export async function turnOnNotifications() {
  if (desktop()) return setEnabled('notifications', true)
  if (!supported()) return false
  const permission = await Notification.requestPermission()
  if (permission === 'granted') setEnabled('notifications', true)
  return permission === 'granted'
}

function watching(agent: string, chat?: string) {
  if (document.hidden || !document.hasFocus()) return false
  const { page, session, phone } = getRoute()
  if (getState().active !== agent) return false
  return chat ? session === chat && (page === 'speak' || (page === 'chat' && (!isNarrow() || phone === 'workspace'))) : page === 'updates'
}

// A tag is the agent, what it is about (a chat or 'updates') and why. It is all
// a click has left once the page was reloaded.
const tagOf = (agent: string, about: string, why = '') => [agent, about, why].join('\n')

function open(tag: string) {
  const [agent, about] = tag.split('\n')
  if (!getState().agents.some(a => a.id === agent)) return
  if (about !== 'updates') return openChat(agent, about)
  setActive(agent)
  navigate(pagePath('updates', agent), { phone: 'workspace' })
}

function show(tag: string, title: string, body: string) {
  if (Date.now() - (announced.get(tag) ?? 0) < repeat) return
  announced.set(tag, Date.now())
  const app = desktop()
  if (app) {
    void app.notifications.show({ title, body, tag }).catch(() => {})
    return
  }
  try {
    const note = new Notification(title, { body, tag, icon: '/icon.png' })
    note.onclick = () => { window.focus(); open(tag); note.close() }
  } catch { /* Android browsers only allow these from a service worker. */ }
}

const cut = (text: string) => text.length > 160 ? text.slice(0, 159).trimEnd() + '…' : text

function reply(agent: Agent, chat: ChatSummary) {
  const group = waiting.get(agent.id)
  if (group) {
    if (group.chat.id !== chat.id) group.more++
    group.chat = chat
    return
  }
  const next = {
    chat, more: 0, timer: setTimeout(() => {
      waiting.delete(agent.id)
      const { chat, more } = next
      show(tagOf(agent.id, chat.id, 'reply'), agent.name, (cut(markdownToPlain(chat.preview)) || 'New message') + (more ? ` (+${more} more)` : ''))
    }, 400),
  }
  waiting.set(agent.id, next)
}

function offer() {
  if (desktop() || !supported() || Notification.permission !== 'default') return
  try {
    if (localStorage.getItem(offered) || localStorage.getItem('azaris.community.notifications')) return
    localStorage.setItem(offered, String(Date.now()))
  } catch { return }
  toast({
    title: 'Get notified when your agents reply?',
    text: 'A notification when a reply or update lands while you’re elsewhere, or an agent is waiting on you. Change it any time in Settings → Preferences.',
    action: { label: 'Turn on', onClick: async () => { await turnOnNotifications() } },
    duration: 0,
  })
}

export function hear(event: LiveEvent, before?: ChatSummary) {
  const agent = getState().agents.find(a => a.id === event.agent)
  if (!agent) return
  if (event.type === 'chat') {
    const { type, agent: _, ...chat } = event
    if (chat.source === 'routine') return // Updates tells what it found.
    const finished = !!before?.running && !chat.running
    if (finished && !chat.archived) offer()
    if (!notificationsOn() || chat.archived || watching(agent.id, chat.id)) return
    if (chat.needsYou && !before?.needsYou) {
      const title = chat.title.trim()
      const tag = tagOf(agent.id, chat.id, 'needs-you')
      announced.delete(tag)
      show(tag, agent.name + ' needs you', title ? `Waiting for your answer in “${title}”` : 'Waiting for your answer')
    } else if (chat.unread && (finished || !before?.unread)) reply(agent, chat)
  } else if (event.type === 'update' && event.preview !== undefined && notificationsOn() && !watching(agent.id)) {
    show(tagOf(agent.id, 'updates'), agent.name + ' · Update', cut(markdownToPlain(event.preview || event.title || '')) || 'New message')
  }
}

export const useNotifier = () => useEffect(() => {
  const app = desktop()
  // On in the app unless turned off there. macOS asks about the first one.
  if (app && !chosen('notifications')) setEnabled('notifications', true)
  const quiet = app?.notifications.onClick(open)
  const stop = onLive(hear)
  return () => { stop(); quiet?.() }
}, [])

export function resetNotificationsForTests() {
  announced.clear()
  waiting.forEach(group => clearTimeout(group.timer))
  waiting.clear()
}
