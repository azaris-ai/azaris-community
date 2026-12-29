import { useEffect, useSyncExternalStore } from 'react'
import { ApiError, get, post, stream } from '../api/client'
import type { Answer, ChatDetail, ChatFile, ChatSummary, Message, Queued, Step, TurnEvent } from '../api/types'
import { blankChat, findChat, forgetChat, lostWorkspace, putChat, subscribe as onStore } from './store'
import { takeRoom } from './tabs'

// One open chat: its messages, its queue and the reply that is on its way.
// The server owns all of it. Leaving a chat only stops listening.

export type Conversation = {
  loaded: boolean
  error?: string
  /** Nothing has been sent in it yet. */
  fresh: boolean
  messages: Message[]
  queue: Queued[]
  /** The unsent text from another browser or an earlier visit. */
  draft: string
  more: boolean
  /** The reply in progress, drawn after the messages. */
  live?: Message
  /** The newest reply, when it came after this chat was opened. */
  arrived?: string
}

export type SendInput = {
  message: string
  files?: ChatFile[]
  model?: string
  modelProvider?: string
  effort?: string
  /** Stop the reply in progress and send this now. */
  steer?: boolean
  /** False when the owner turned suggested replies off. */
  suggestions?: boolean
  /** The message is what the agent works on by itself from now on. */
  goal?: boolean
  /** How many turns it may take on its own. */
  goalTurns?: number
  /** It was said out loud, and the reply is heard. */
  voice?: boolean
}

const blank: Conversation = { loaded: false, fresh: false, messages: [], queue: [], draft: '', more: false }

// Text typed in a chat that does not exist yet stays in this browser, so
// that typing alone never adds a chat to the list.
const draftKey = 'azaris.community.draft.'
export function newChatDraft(id: string) {
  try { return localStorage.getItem(draftKey + id) ?? '' } catch { return '' }
}
function keepNewChatDraft(id: string, text: string) {
  try { text ? localStorage.setItem(draftKey + id, text) : localStorage.removeItem(draftKey + id) } catch { /* This visit only. */ }
}

/** The question the reply waits on. What is typed next answers it. */
export const openQuestion = (live: Message | undefined) => live?.steps?.find(s => s.kind === 'question' && s.status === 'pending')

const emptyReply = (): Message => ({ id: 'live', role: 'assistant', at: Date.now(), text: '', steps: [] })

export class ChatSession {
  private state = blank
  private listeners = new Set<() => void>()
  private abort?: AbortController
  private reading?: AbortController
  private unlisten?: () => void
  private viewers = 0
  /** Somebody listens to the replies, so they are read behind other tabs too. */
  private heard = 0
  private wasRunning = false
  private lastSeen = 0
  /** What was just sent. A page read a moment earlier does not have it yet. */
  private sent?: Message
  private draftTimer?: ReturnType<typeof setTimeout>

  constructor(readonly agent: string, readonly id: string, fresh = false) {
    if (fresh) this.state = { ...blank, loaded: true, fresh: true, draft: newChatDraft(id) }
  }

  get = () => this.state
  subscribe = (update: () => void) => {
    this.listeners.add(update)
    return () => { this.listeners.delete(update) }
  }
  private set(change: Partial<Conversation>) {
    this.state = { ...this.state, ...change }
    this.listeners.forEach(update => update())
  }

  /** Marks a reply that was not there a moment ago. */
  private arrival(messages: Message[]) {
    const last = messages.at(-1)
    return this.state.loaded && last?.role === 'assistant' && !this.state.messages.some(m => m.id === last.id) ? { arrived: last.id } : {}
  }

  private summary = () => findChat(this.agent, this.id)

  /** Start following this chat. Returns how to stop. */
  open() {
    if (++this.viewers === 1) {
      const unfollow = onStore(this.follow)
      document.addEventListener('visibilitychange', this.look)
      this.unlisten = () => { unfollow(); document.removeEventListener('visibilitychange', this.look) }
      if (!this.state.fresh) void this.load()
      this.follow()
    }
    return () => {
      if (--this.viewers) return
      this.unlisten?.()
      this.reading?.abort()
      this.reading = undefined
      this.wasRunning = false
      this.state = { ...this.state, arrived: undefined }
    }
  }

  /** Go on reading replies while nobody sees this tab. Returns how to stop. */
  keepReading() {
    this.heard++
    this.follow()
    return () => { if (!--this.heard && document.hidden) this.look() }
  }

  private get unseen() { return document.hidden && !this.heard }

  /** A tab nobody sees lets go of the reply, and picks it up again later. */
  private look = () => {
    if (this.unseen) {
      this.reading?.abort()
      this.reading = undefined
    } else if (this.summary()?.running) {
      void this.load()
      this.follow()
    }
  }

  /** The list says when a reply starts, ends or arrives from elsewhere. */
  private follow = () => {
    const chat = this.summary()
    if (!chat) return
    const { running, updatedAt } = chat
    if (running && !this.reading && !this.unseen) void this.read()
    if (!running && !this.reading && (this.wasRunning || (this.lastSeen && updatedAt > this.lastSeen))) void this.load()
    this.wasRunning = running
    this.lastSeen = updatedAt
  }

  async load() {
    this.abort?.abort()
    const { signal } = this.abort = new AbortController()
    try {
      const page = await get<ChatDetail>('/api/chats?id=' + this.id, { agent: this.agent, signal })
      const kept = this.state.messages.filter(m => page.more && m.at < (page.messages[0]?.at ?? 0))
      if (page.messages.some(m => m.id === this.sent?.id)) this.sent = undefined
      if (this.summary()) putChat(this.agent, page.chat)
      this.set({
        loaded: true, error: undefined, fresh: false, draft: page.draft ?? '', queue: page.queue ?? [],
        messages: [...kept, ...page.messages, ...(this.sent ? [this.sent] : [])], more: kept.length ? this.state.more : page.more,
        ...(!this.reading && { live: undefined }),
        ...this.arrival(page.messages),
      })
    } catch (error) {
      if (signal.aborted) return
      // An address can name a chat nobody has written in yet.
      if (error instanceof Error && 'status' in error && error.status === 404) this.set({ ...blank, loaded: true, fresh: true, draft: newChatDraft(this.id) })
      else this.set({ error: lostWorkspace(error) ? 'Reload the page to go on.' : 'Couldn’t load this chat.' })
    }
  }

  async loadMore() {
    const first = this.state.messages[0]
    if (!first || !this.state.more) return
    const page = await get<ChatDetail>(`/api/chats?id=${this.id}&before=${first.id}`, { agent: this.agent })
    if (this.state.messages[0] === first) this.set({ messages: [...page.messages, ...this.state.messages], more: page.more })
  }

  /** Follow the running reply from its start, until it ends. */
  private async read() {
    const { signal } = this.reading = new AbortController()
    let ended = false, wait = 300
    if (!this.state.live) this.set({ live: emptyReply() })
    while (!ended && !signal.aborted) {
      const leave = await takeRoom()
      const visit = new AbortController(), end = () => visit.abort()
      let glance: ReturnType<typeof setTimeout> | undefined
      signal.addEventListener('abort', end)
      try {
        if (!signal.aborted) await stream<TurnEvent>('/api/chat/stream?sessionId=' + this.id, event => {
          wait = 300
          // Too many tabs follow a reply already. The stream starts with all
          // there is so far, so take that, go, and look again in a while.
          if (!leave) glance ??= setTimeout(end, 200)
          if (event.type === 'done' || event.type === 'error' || event.type === 'idle') ended = true
          this.apply(event)
        }, { signal: visit.signal, agent: this.agent })
      } catch { /* Tried again below, for as long as the chat is running. */ }
      clearTimeout(glance)
      signal.removeEventListener('abort', end)
      leave?.()
      if (ended || signal.aborted || !this.summary()?.running) break
      wait = Math.min(wait * 2, 5000)
      await new Promise(resolve => setTimeout(resolve, leave ? wait : 2000))
      if (!this.summary()?.running) break
    }
    if (signal.aborted) return
    this.reading = undefined
    await this.load()
    // A queued message can have started the next reply by now.
    if (!this.reading) this.set({ live: undefined })
    this.follow()
  }

  private apply(event: TurnEvent) {
    const live = this.state.live
    if (event.type === 'start') this.set({ live: { ...emptyReply(), id: event.id, at: event.at } })
    else if (event.type === 'reset') this.set({ live: { ...emptyReply(), ...(live && { id: live.id, at: live.at }) } })
    else if (event.type === 'message') {
      const { messages } = this.state
      const at = messages.findIndex(m => m.id === event.message.id)
      this.set({ ...this.arrival([event.message]), messages: at < 0 ? [...messages, event.message] : messages.map((m, i) => i === at ? event.message : m) })
      if (event.message.role === 'assistant') this.set({ live: undefined })
    } else if (!live) return
    else if (event.type === 'delta') this.set({ live: { ...live, text: live.text + event.text } })
    else if (event.type === 'step') this.set({ live: { ...live, steps: withStep(live.steps ?? [], event.step) } })
    else if (event.type === 'file') this.set({ live: { ...live, files: [...(live.files ?? []).filter(f => f.id !== event.file.id), event.file] } })
    else if (event.type === 'error') this.set({ live: { ...live, error: event.error } })
  }

  /** Send, answer the open question, or queue when a reply is running.
   * Throws when the server refuses. */
  async send({ message, files, ...options }: SendInput) {
    const question = !files?.length && !options.steer && openQuestion(this.state.live)
    if (question) {
      try { await this.respond(question, message); return }
      // The question is gone, so this is a message like any other.
      catch (error) { if (!(error instanceof ApiError && error.status === 409)) throw error }
    }
    const turnId = crypto.randomUUID(), at = Date.now()
    const before = this.summary()
    const mine: Message = { id: turnId, role: 'user', at, text: message, ...(files?.length && { files }) }
    const queued = !!before?.running && !options.steer
    clearTimeout(this.draftTimer)
    if (queued) this.set({ queue: [...this.state.queue, { id: turnId, text: message, files, at }], draft: '' })
    else {
      this.sent = mine
      this.lastSeen = at
      this.set({ messages: [...this.state.messages, mine], fresh: false, draft: '' })
      const title = message.replace(/\s+/g, ' ').trim().slice(0, 80) || files?.[0]?.name || 'New chat'
      const chat: ChatSummary = before ?? blankChat(this.id, { title })
      putChat(this.agent, { ...chat, preview: message, lastRole: 'user', updatedAt: at, archived: false })
    }
    try {
      await post('/api/chat', {
        sessionId: this.id, turnId, message, attachments: files?.map(f => f.id) ?? [], ...options,
      }, { agent: this.agent })
      if (!queued) putChat(this.agent, { ...(this.summary() ?? blankChat(this.id)), running: true })
    } catch (error) {
      if (this.sent === mine) this.sent = undefined
      this.set(queued ? { queue: this.state.queue.filter(q => q.id !== turnId) }
        : { messages: this.state.messages.filter(m => m !== mine), fresh: !before && this.state.messages.length === 1 })
      if (!queued) before ? putChat(this.agent, before) : forgetChat(this.agent, this.id)
      throw error
    }
  }

  stop = () => post('/api/chat/stop', { sessionId: this.id }, { agent: this.agent })

  async unqueue(id: string) {
    const { queue } = this.state
    this.set({ queue: queue.filter(q => q.id !== id) })
    try { await post('/api/chat/queue', { sessionId: this.id, remove: id }, { agent: this.agent }) }
    catch (error) { this.set({ queue }); throw error }
  }

  /** Stop the reply in progress and send a queued message in its place. */
  sendNow = (id: string) => post('/api/chat/queue', { sessionId: this.id, now: id }, { agent: this.agent })

  respond = (step: Step, answer: Answer) =>
    post('/api/respond', { sessionId: this.id, id: step.id, ...(typeof answer === 'object' && 'decline' in answer ? answer : { answer }) }, { agent: this.agent })

  /** Go on with a reply that was cut off, or ask again after one that failed. */
  async resume() {
    await post('/api/chat', { sessionId: this.id, resume: true }, { agent: this.agent })
    putChat(this.agent, { ...(this.summary() ?? blankChat(this.id)), running: true })
  }

  /** Take on no more turns for the chat's goal, and stop the one in progress. */
  stopGoal = () => post('/api/chat/goal', { sessionId: this.id, stop: true }, { agent: this.agent })

  /** Keep unsent text on the server, so it is there on the next device too. */
  saveDraft(draft: string) {
    if (draft === this.state.draft) return
    this.state = { ...this.state, draft }
    clearTimeout(this.draftTimer)
    if (this.state.fresh && !this.summary()) return keepNewChatDraft(this.id, draft)
    this.draftTimer = setTimeout(() => {
      post('/api/chats', { id: this.id, draft }, { agent: this.agent, keepalive: true }).catch(() => {})
    }, 600)
  }
}

export const withStep = (steps: Step[], step: Step) =>
  steps.some(s => s.id === step.id) ? steps.map(s => s.id === step.id ? { ...s, ...step } : s) : [...steps, step]

// Recently opened chats stay in memory, so going back to one is instant.
const sessions = new Map<string, ChatSession>()
const kept = 20

export function chatSession(agent: string, id: string, fresh = false) {
  const key = agent + '/' + id
  let session = sessions.get(key)
  if (!session) session = new ChatSession(agent, id, fresh)
  sessions.delete(key)
  sessions.set(key, session)
  for (const [old] of sessions) if (sessions.size > kept) sessions.delete(old)
  return session
}

export const forgetSessionsForTests = () => sessions.clear()

export function useConversation(agent: string, id: string) {
  const session = chatSession(agent, id)
  const state = useSyncExternalStore(session.subscribe, session.get)
  useEffect(() => session.open(), [session])
  return { session, ...state }
}
