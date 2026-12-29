import { useSyncExternalStore } from 'react'
import { agentFetch, ApiError, get, post, setRequestAgent, setRequestMode, stream } from '../api/client'
import type { Agent, AgentStatus, ChatSummary, Effort, LiveEvent, Mode, Roster, Status } from '../api/types'
import { toastError } from '../ui/Toast'
import { importOldHistory } from './importHistory'
import { rememberAgent, rememberProfile, rememberedAgent, withSavedProfile } from './savedAgent'
import { inOneTab } from './tabs'
import { inSidebarOrder } from './workspacePrefs'

/** What a page holds for the owner while it is closed. */
export type Signals = { updates: number; review: number; routineFailed: boolean }
export const noSignals: Signals = { updates: 0, review: 0, routineFailed: false }

export type AppState = {
  /** `moved` means this server now runs another workspace. `signed-out` means
   * it wants the owner to open Azaris again. */
  phase: 'loading' | 'ready' | 'failed' | 'moved' | 'signed-out'
  mode: Mode
  onDevice?: boolean
  agents: Agent[]
  active: string
  /** A missing list has not arrived yet. */
  chats: Record<string, ChatSummary[] | undefined>
  /** The agents whose list could not be read. */
  chatsFailed: Record<string, boolean | undefined>
  status: Record<string, Status | undefined>
  signals: Record<string, Signals | undefined>
  /** The server does not answer. It is being tried again. */
  offline: boolean
}

const initial: AppState = {
  phase: 'loading', mode: 'managed', agents: [], active: 'default', chats: {}, chatsFailed: {}, status: {}, signals: {}, offline: false,
}

let state = initial
const listeners = new Set<() => void>()
export type LiveListener = (event: LiveEvent, before: ChatSummary | undefined) => void
const liveListeners = new Set<LiveListener>()

export const getState = () => state
export function subscribe(update: () => void) {
  listeners.add(update)
  return () => { listeners.delete(update) }
}
function set(change: Partial<AppState>) {
  state = { ...state, ...change }
  listeners.forEach(update => update())
}

/** Hear each live event, with the chat as it was before it. */
export function onLive(listener: LiveListener) {
  liveListeners.add(listener)
  return () => { liveListeners.delete(listener) }
}

export const useStore = <T>(pick: (state: AppState) => T) => useSyncExternalStore(subscribe, () => pick(state))

export const useAgents = () => useStore(s => s.agents)
export const useAgent = () => useStore(activeAgent)
/** The open agent's connection. Undefined until the first answer. */
export const useStatus = () => useStore(s => s.status[s.active])
/** Undefined until the list has arrived. */
export const useChats = (agent: string) => useStore(s => s.chats[agent])
export const activeAgent = (s: AppState) => s.agents.find(a => a.id === s.active) ?? s.agents[0]

// Chat lists

/** A routine's run is on Updates and Activity. It joins the chats once the
 * owner writes in it. */
export const listedChats = (chats: ChatSummary[]) => chats.filter(c => c.source !== 'routine')

/** Pinned first, then the newest. */
export const sortChats = (chats: ChatSummary[]) =>
  [...chats].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt)

export const latestChat = (chats: ChatSummary[] | undefined) =>
  chats && live(chats).reduce<ChatSummary | undefined>((best, c) => !best || c.updatedAt > best.updatedAt ? c : best, undefined)

const live = (chats: ChatSummary[] | undefined) => listedChats(chats ?? []).filter(c => !c.archived)
export const unreadCount = (chats: ChatSummary[] | undefined) => live(chats).reduce((sum, c) => sum + Number(c.unread), 0)

export type Activity = 'idle' | 'working' | 'needs-you'
export const agentActivity = (chats: ChatSummary[] | undefined): Activity =>
  chats?.some(c => c.needsYou) ? 'needs-you' : chats?.some(c => c.running) ? 'working' : 'idle'
export const useActivity = (agent: string) => useStore(s => s.offline ? 'idle' : agentActivity(s.chats[agent]))
export const useUnread = (agent: string) => useStore(s => unreadCount(s.chats[agent]))
export const useSignals = (agent: string) => useStore(s => s.signals[agent] ?? noSignals)

function setChats(agent: string, change: (chats: ChatSummary[]) => ChatSummary[]) {
  set({ chats: { ...state.chats, [agent]: change(state.chats[agent] ?? []) } })
}

export const findChat = (agent: string, id: string | undefined) => state.chats[agent]?.find(c => c.id === id)

/** Forget a chat the server never got. */
export const forgetChat = (agent: string, id: string) => setChats(agent, list => list.filter(c => c.id !== id))

/** Show a chat at once, before the server's own copy of it arrives. */
export function putChat(agent: string, chat: ChatSummary) {
  setChats(agent, list => [chat, ...list.filter(c => c.id !== chat.id)])
}

export const blankChat = (id: string, extra: Partial<ChatSummary> = {}): ChatSummary => ({
  id, title: 'New chat', preview: '', updatedAt: Date.now(), pinned: false, archived: false, unread: false,
  running: false, needsYou: false, source: 'web', ...extra,
})

/** An empty model or effort follows the agent's own again. */
export type ChatChange = Partial<Pick<ChatSummary, 'title' | 'pinned' | 'archived' | 'model' | 'modelProvider'>> & { effort?: Effort | ''; read?: boolean }

/** Change a chat here now, and undo it if the server says no. */
export async function saveChat(agent: string, id: string, change: ChatChange) {
  const before = findChat(agent, id)
  const { read, ...fields } = change
  const rest = { ...fields, ...(fields.effort === '' && { effort: undefined }) } as Partial<ChatSummary>
  if (before) setChats(agent, list => list.map(c => c.id === id ? { ...c, ...rest, ...(read && { unread: false }) } : c))
  try { await post('/api/chats', { id, ...change }, { agent }) }
  catch (error) {
    if (before && !read) {
      const undo = Object.fromEntries(Object.keys(rest).map(key => [key, before[key as keyof ChatSummary]]))
      setChats(agent, list => list.map(c => c.id === id ? { ...c, ...undo } : c))
    }
    throw error
  }
}

/** The same, for a change with nowhere else to say that it failed. */
export const changeChat = (agent: string, id: string, change: ChatChange) => saveChat(agent, id, change).catch(error => {
  if (!change.read && findChat(agent, id)) toastError('Couldn’t save that change', error)
})

export async function removeChat(agent: string, id: string) {
  const before = findChat(agent, id)
  setChats(agent, list => list.filter(c => c.id !== id))
  try { await post('/api/chats/delete', { id }, { agent }) }
  catch (error) {
    if (before) putChat(agent, before)
    toastError('Couldn’t delete the chat', error)
  }
}

// Agents

export function setActive(id: string) {
  if (!state.agents.some(a => a.id === id)) return
  setRequestAgent(id)
  rememberAgent(state.mode, id)
  if (id === state.active) return
  set({ active: id })
  void readStatus(id)
}

const setAgent = (id: string, change: Partial<Agent>) =>
  set({ agents: state.agents.map(a => a.id === id ? { ...a, ...change } : a) })

/** The parts of a look a save can change. A picture is uploaded on its own,
 * so here it, like the job, can only be cleared. */
export type LookChange = { emoji?: string; letter?: boolean; label?: string; avatar?: ''; job?: '' }

export async function createAgent(name: string, color: string, look: LookChange = {}) {
  const agent = await post<Agent>('/api/agents', { action: 'create', name, color, ...look })
  if (!state.agents.some(a => a.id === agent.id)) set({ agents: [...state.agents, agent], chats: { [agent.id]: [], ...state.chats } })
  return agent
}

export async function updateAgent(id: string, name: string, color: string, look: LookChange = {}) {
  showProfile(await post<Agent>('/api/agents', { action: 'update', id, name, color, ...look }))
}

export async function uploadPicture(id: string, file: File) {
  const body = new FormData()
  body.append('file', file)
  const response = await agentFetch('/api/agents/avatar', { method: 'POST', body, agent: id })
  const data = await response.json().catch(() => undefined)
  if (!response.ok) throw Error(data?.error ?? 'The picture couldn’t be saved.')
  showProfile(data)
}

/** The answer leaves out what is no longer set. */
function showProfile(agent: Agent) {
  rememberProfile(state.mode, agent)
  setAgent(agent.id, { emoji: undefined, letter: undefined, avatar: undefined, label: undefined, job: undefined, ...agent })
}

export function renameAgent(agent: Agent, raw: string) {
  const name = raw.trim()
  if (!name || name === agent.name) return
  setAgent(agent.id, { name })
  updateAgent(agent.id, name, agent.color).catch(error => {
    setAgent(agent.id, { name: agent.name })
    toastError('Rename failed', error)
  })
}

export type Power = 'start' | 'stop' | 'restart'
const under = { start: 'starting', stop: 'stopping', restart: 'restarting' } as const

/** Start, stop or restart an agent. Throws the reason it could not. */
export async function powerAgent({ id, status }: Agent, action: Power) {
  setAgent(id, { status: under[action] })
  try { setAgent(id, { status: (await post<{ status: AgentStatus }>('/api/agent/power', { action }, { agent: id })).status }) }
  catch (error) {
    setAgent(id, { status })
    void refreshAgents()
    throw error
  } finally { void readStatus(id) }
}

export const restartAgent = (agent: Agent, action: Power = 'restart') =>
  powerAgent(agent, action).catch(error => toastError(`Couldn’t ${action} ${agent.name}`, error))

export async function deleteAgent(id: string) {
  await post('/api/agents', { action: 'delete', id })
  dropAgent(id)
}

function dropAgent(id: string) {
  const agents = state.agents.filter(a => a.id !== id)
  const { [id]: _, ...chats } = state.chats
  set({ agents, chats })
  if (state.active === id) setActive(inSidebarOrder(agents)[0].id)
}

const settled = new Set(['running', 'idle', 'stopped', 'failed', undefined])
/** Restarting or starting: another restart would only get in its way. */
export const isBusyStatus = (agent: Agent) => !settled.has(agent.status)

let statusTimer: ReturnType<typeof setTimeout> | undefined

export async function readStatus(agent = state.active) {
  let status: Status
  try {
    const raw = await get<Status>('/api/status', { agent, signal: AbortSignal.timeout(12000) })
    if ((raw.mode !== 'live' && raw.mode !== 'replay') || typeof raw.connected !== 'boolean') throw Error('Unexpected status')
    status = { mode: raw.mode, connected: raw.connected, managed: raw.managed === true, configured: raw.configured === true, ...(raw.computer && { computer: raw.computer }) }
  } catch (error) {
    const over = lostWorkspace(error)
    if (over) return set({ phase: over })
    const last = state.status[agent] ?? { mode: state.mode === 'replay' ? 'replay' : 'live', managed: state.mode === 'managed', configured: true }
    status = { ...last, connected: false, problem: error instanceof ApiError ? error.message : 'Can’t reach this agent.' }
  }
  set({ status: { ...state.status, [agent]: status } })
  if (agent !== state.active) return
  clearTimeout(statusTimer)
  // Setting up is not waiting: only an agent with a model comes up by itself.
  const waiting = status.problem || (status.managed && status.configured && !status.connected)
  if (waiting || status.computer) statusTimer = setTimeout(() => readStatus(agent), waiting ? 3000 : 10_000)
}

/** Why this page can't go on, when only loading it again helps. */
export const lostWorkspace = (error: unknown) => !(error instanceof ApiError) ? undefined
  : error.status === 409 && /workspace mode/i.test(error.message) ? 'moved'
  : error.status === 401 && error.body?.code === 'signedOut' ? 'signed-out' : undefined

// Signals. The server counts them, so every window shows the same.

const setSignals = (agent: string, change: Partial<Signals>) =>
  set({ signals: { ...state.signals, [agent]: { ...noSignals, ...state.signals[agent], ...change } } })

const countedBy = (agents: Agent[]): AppState['signals'] => Object.fromEntries(agents.map(a =>
  [a.id, { updates: a.updates ?? 0, review: a.review ?? 0, routineFailed: a.routineFailed ?? false }]))

// Live events

export function applyEvent(event: LiveEvent) {
  if (event.type === 'ready') return
  if (event.type === 'preferences' || event.type === 'apps' || event.type === 'voice') return liveListeners.forEach(listener => listener(event, undefined))
  const { agent } = event
  const before = event.type === 'chat' || event.type === 'chatDeleted' ? findChat(agent, event.id) : undefined
  if (event.type === 'chat') {
    const { type, agent: _, ...chat } = event
    // It is the whole summary: what it leaves out is no longer set.
    setChats(agent, list => before ? list.map(c => c.id === chat.id ? chat : c) : [chat, ...list])
  } else if (event.type === 'chatDeleted') {
    setChats(agent, list => list.filter(c => c.id !== event.id))
  } else if (event.type === 'agent') {
    const { type, agent: _, deleted, ...change } = event
    if (deleted) { if (state.agents.some(a => a.id === agent)) dropAgent(agent) }
    else if (state.agents.some(a => a.id === agent)) setAgent(agent, { ...change, id: agent })
    // A bare event only says that something about the agent changed.
    if (!deleted) void refreshAgents()
    if (agent === state.active) void readStatus(agent)
  } else if (event.type === 'update') {
    if (event.unread !== undefined) setSignals(agent, { updates: event.unread })
  } else if (event.type === 'review') {
    if (event.waiting !== undefined) setSignals(agent, { review: event.waiting })
  } else if (event.type === 'routine') {
    // Another routine may still be failing. Only the server knows.
    void refreshAgents()
  }
  liveListeners.forEach(listener => listener(event, before))
}

export async function loadChats(agent: string) {
  try {
    const { chats } = await get<{ chats: ChatSummary[] }>('/api/chats', { agent })
    // A chat opened here but not saved yet would vanish under its reader.
    const unsaved = (state.chats[agent] ?? []).filter(c => c.running && !chats.some(s => s.id === c.id))
    set({ chats: { ...state.chats, [agent]: [...unsaved, ...chats] }, chatsFailed: { ...state.chatsFailed, [agent]: false } })
  } catch {
    // A list that is already on screen stays. It is read again on reconnect.
    if (!state.chats[agent]) set({ chatsFailed: { ...state.chatsFailed, [agent]: true } })
  }
}

const loadAllChats = () => Promise.all(state.agents.map(a => loadChats(a.id)))

/** What the tab that reads the live events tells the others. */
type Word = LiveEvent | { type: 'open' } | { type: 'offline' }

function hear(word: Word) {
  if (word.type === 'offline') { if (!state.offline) set({ offline: true }) }
  else if (word.type === 'open') {
    if (state.offline) set({ offline: false })
    // Anything sent before the stream opened was missed.
    void refreshAgents()
    void readStatus()
    void loadAllChats()
  } else applyEvent(word)
}

async function listen(tell: (word: Word) => void, signal: AbortSignal) {
  let wait = 1000, failed = 0
  while (!signal.aborted) {
    try {
      await stream<LiveEvent>('/api/events', tell, {
        signal,
        onOpen() {
          wait = 1000
          failed = 0
          tell({ type: 'open' })
        },
      })
    } catch (error) {
      if (signal.aborted) return
      const over = lostWorkspace(error)
      if (over) return set({ phase: over })
    }
    if (signal.aborted) return
    // A closed stream is retried at once and quietly. Only a server that does
    // not answer is worth telling anyone about.
    if (++failed > 2) tell({ type: 'offline' })
    await new Promise(resolve => setTimeout(resolve, wait))
    wait = Math.min(wait * 2, 5000)
  }
}

export async function refreshAgents() {
  try {
    const roster = await get<Roster>('/api/agents')
    const agents = withSavedProfile(roster)
    set({ agents, signals: countedBy(agents) })
    if (!agents.some(a => a.id === state.active)) setActive(agents[0].id)
  } catch { /* The next event or reload brings it. */ }
}

let running: AbortController | undefined

/** Load everything and stay connected. `wanted` is the agent in the address. */
export async function startStore(wanted?: string) {
  running?.abort()
  const { signal } = running = new AbortController()
  try {
    const roster = await get<Roster>('/api/agents')
    if (signal.aborted) return
    if (!roster.agents?.length) throw Error('No agents')
    setRequestMode(roster.mode)
    const agents = withSavedProfile(roster)
    const has = (id?: string | null) => agents.some(a => a.id === id) ? id! : undefined
    const active = has(wanted) ?? has(rememberedAgent(roster.mode)) ?? inSidebarOrder(agents)[0].id
    setRequestAgent(active)
    rememberAgent(roster.mode, active)
    set({ phase: 'ready', mode: roster.mode, onDevice: roster.onDevice, agents, active, signals: countedBy(agents) })
  } catch (error) {
    if (!signal.aborted) set({ phase: lostWorkspace(error) ?? 'failed' })
    return
  }
  void readStatus()
  await importOldHistory(state.mode, state.agents)
  if (signal.aborted) return
  // Another workspace at this address has events of its own.
  inOneTab<Word>('live.' + state.mode, signal, async (say, turn) => {
    await listen(word => { say(word); hear(word) }, turn)
    // Another tab took over while this one was frozen. Catch up.
    if (turn.aborted && !signal.aborted) hear({ type: 'open' })
  }, hear)
  await loadAllChats()
}

export function stopStore() {
  running?.abort()
  clearTimeout(statusTimer)
}

export function resetStoreForTests(change: Partial<AppState> = {}) {
  stopStore()
  state = { ...initial, ...change }
  setRequestAgent(state.active)
  setRequestMode(undefined)
  listeners.forEach(update => update())
}

