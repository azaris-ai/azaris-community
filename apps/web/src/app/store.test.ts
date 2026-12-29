// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { uuid } from '../mock/server'
import { start, stop, until } from '../mock/testing'
import {
  agentActivity, applyEvent, changeChat, createAgent, deleteAgent, getState, latestChat, listedChats, loadChats, putChat, readStatus, refreshAgents, removeChat, renameAgent, sortChats, startStore, stopStore, unreadCount,
} from './store'
import type { ChatSummary } from '../api/types'

vi.mock('../ui/Toast', () => ({ toastError: vi.fn(), toast: vi.fn() }))
const { toastError } = await import('../ui/Toast')

const team = [{ id: 'default', name: 'Atlas', color: '#3868ee' }, { id: 'fern', name: 'Fern', color: '#22c55e' }]
const a = uuid(1), b = uuid(2)
let server: ReturnType<typeof start>
beforeEach(() => {
  server = start({ agents: team, chats: { default: [{ id: a, title: 'One' }, { id: b, title: 'Two' }], fern: [{ id: uuid(3), title: 'Three', unread: true }] } })
})
afterEach(stop)

const chat = (id: string, agent = 'default') => getState().chats[agent]?.find(c => c.id === id)
const begin = async (wanted?: string) => { await startStore(wanted); await until(() => getState().status[getState().active]) }

it('loads every agent’s chats and follows live events for all of them', async () => {
  await begin()
  expect(getState()).toMatchObject({ phase: 'ready', active: 'default' })
  expect(unreadCount(getState().chats.fern)).toBe(1)
  await until(() => server.calls.some(c => c.path === '/api/events'))
  server.emit({ type: 'chat', agent: 'fern', ...chat(uuid(3), 'fern')!, running: true })
  await until(() => agentActivity(getState().chats.fern) === 'working')
  server.emit({ type: 'chat', agent: 'fern', ...chat(uuid(3), 'fern')!, needsYou: true })
  await until(() => agentActivity(getState().chats.fern) === 'needs-you')
  server.emit({ type: 'chatDeleted', agent: 'default', id: a })
  await until(() => !chat(a))
})

it('opens the agent in the address, then the last one used, then the first', async () => {
  await begin('fern')
  expect(getState().active).toBe('fern')
  await begin()
  expect(getState().active).toBe('fern')
  await begin('gone')
  expect(getState().active).toBe('fern')
})

it('shows a change at once and takes it back when the server refuses', async () => {
  await begin()
  const change = changeChat('default', a, { title: 'Renamed', pinned: true })
  expect(chat(a)).toMatchObject({ title: 'Renamed', pinned: true })
  await change
  expect(server.chats()[0]).toMatchObject({ title: 'Renamed', pinned: true })
  vi.stubGlobal('fetch', async () => Response.json({ error: 'No.' }, { status: 500 }))
  await changeChat('default', a, { archived: true })
  expect(chat(a)!.archived).toBe(false)
  await removeChat('default', b)
  expect(chat(b)).toBeTruthy()
  expect(toastError).toHaveBeenCalledTimes(2)
})

it('creates, renames and deletes agents, and keeps the names it was given', async () => {
  await begin()
  const made = await createAgent('Moss', '#111111')
  await until(() => getState().agents.length === 3)
  expect(getState().chats[made.id]).toEqual([])
  renameAgent(getState().agents[2], '  Mossy ')
  await until(() => server.agents()[2].name === 'Mossy')
  await deleteAgent(made.id)
  expect(getState().agents.map(x => x.id)).toEqual(['default', 'fern'])
})

it('moves to another agent when the open one is deleted elsewhere', async () => {
  await begin('fern')
  applyEvent({ type: 'agent', agent: 'fern', deleted: true })
  expect(getState().active).toBe('default')
  expect(getState().chats.fern).toBeUndefined()
})

it('shows what the server counts', async () => {
  server = start({ agents: server.agents(), runtime: { fern: {
    review: [{ title: 'Reply to Dana' }], updates: [{ title: 'Brief' }], routines: [{ name: 'Rota', runs: [{ startedAt: '', finishedAt: '', status: 'failed', output: '' }] }],
  } } })
  await begin()
  expect(getState().signals.fern).toEqual({ updates: 1, review: 1, routineFailed: true })
  applyEvent({ type: 'update', agent: 'fern', title: 'Brief', preview: 'Two things', unread: 2 })
  applyEvent({ type: 'review', agent: 'fern', status: 'waiting', waiting: 0 })
  expect(getState().signals.fern).toEqual({ updates: 2, review: 0, routineFailed: true })
})

it('says so when it can’t start, and when another workspace took over', async () => {
  vi.stubGlobal('fetch', async () => { throw TypeError('offline') })
  await startStore()
  expect(getState().phase).toBe('failed')
  vi.stubGlobal('fetch', server.fetch)
  await begin()
  vi.stubGlobal('fetch', async () => Response.json({ error: 'Workspace mode changed. Reload the page.' }, { status: 409 }))
  await readStatus()
  expect(getState().phase).toBe('moved')
  vi.stubGlobal('fetch', async () => Response.json({ error: 'Open Azaris again to sign in.', code: 'signedOut' }, { status: 401 }))
  await startStore()
  expect(getState().phase).toBe('signed-out')
})

it('takes a chat event as the whole chat', async () => {
  await begin()
  putChat('default', { ...chat(a)!, effort: 'high', model: 'm', modelProvider: 'p', lastRole: 'user' })
  const { effort, model, modelProvider, lastRole, ...rest } = chat(a)!
  applyEvent({ type: 'chat', agent: 'default', ...rest, preview: 'The answer' })
  expect(chat(a)).toEqual({ ...rest, preview: 'The answer' })
})

it('says when an agent’s chats or status can’t be read, until they can', async () => {
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => path === '/api/chats' ? new Response('', { status: 500 })
    : path === '/api/status' ? Response.json({ error: 'This agent is unavailable.' }, { status: 404 }) : server.fetch(path, init))
  await begin()
  expect(getState().chats.default).toBeUndefined()
  expect(getState().chatsFailed.default).toBe(true)
  expect(getState().status.default).toMatchObject({ connected: false, problem: 'This agent is unavailable.' })
  vi.stubGlobal('fetch', server.fetch)
  await loadChats('default')
  await readStatus()
  expect(getState().chats.default).toHaveLength(2)
  expect(getState().chatsFailed.default).toBe(false)
  expect(getState().status.default!.problem).toBeUndefined()
})

it('says when the server is gone, and catches up when it is back', async () => {
  await begin()
  await until(() => server.calls.some(c => c.path === '/api/events'))
  stopStore()
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/events') throw TypeError('Failed to fetch')
    return server.fetch(path, init)
  })
  await startStore()
  expect(getState().offline).toBe(false)
  await until(() => getState().offline)
  server.chats()[0].title = 'Changed meanwhile'
  vi.stubGlobal('fetch', server.fetch)
  await until(() => !getState().offline, 6000)
  await until(() => chat(a)!.title === 'Changed meanwhile')
})

it('keeps a list on screen when a refresh fails', async () => {
  await begin()
  vi.stubGlobal('fetch', async () => new Response('', { status: 502 }))
  await refreshAgents()
  expect(getState().agents).toHaveLength(2)
})

it('sorts pinned chats first and never counts archived ones or routine runs', () => {
  const c = (id: string, extra: Partial<ChatSummary>) => ({ id, updatedAt: 1, pinned: false, archived: false, unread: false, ...extra }) as ChatSummary
  const list = [c('old', {}), c('new', { updatedAt: 3, unread: true }), c('pinned', { pinned: true }), c('gone', { archived: true, updatedAt: 9, unread: true })]
  expect(sortChats(list).map(x => x.id)).toEqual(['pinned', 'gone', 'new', 'old'])
  expect(latestChat(list)!.id).toBe('new')
  expect(unreadCount(list)).toBe(1)
  const run = c('run', { source: 'routine', updatedAt: 9, unread: true })
  expect(listedChats([run, ...list])).toEqual(list)
  expect(latestChat([run, ...list])!.id).toBe('new')
  expect(unreadCount([run, ...list])).toBe(1)
})
