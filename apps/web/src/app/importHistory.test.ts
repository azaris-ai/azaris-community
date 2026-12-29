// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { uuid } from '../mock/server'
import { start, stop } from '../mock/testing'
import { importOldHistory, oldHistoryKey, readOldChats } from './importHistory'

const a = uuid(1), b = uuid(2)
const agents = [{ id: 'default', name: 'Atlas', color: '#3868ee' }, { id: 'fern', name: 'Fern', color: '#22c55e' }]
const turn = (question: string, at: number, extra = {}) => ({ question, answer: 'Answer to ' + question, at, ...extra })
let server: ReturnType<typeof start>
beforeEach(() => { server = start({ agents }) })
afterEach(stop)

it('keeps the storage keys of earlier releases, apart for each agent and mode', () => {
  expect(oldHistoryKey('managed', 'default')).toBe('azaris.community.history.v1.managed')
  expect(oldHistoryKey('external', 'default')).toBe('azaris.community.history.v1.live')
  expect(oldHistoryKey('replay', 'fern')).toBe('azaris.community.history.v1.replay.fern')
})

it('moves every agent’s chats to the server once, then clears the browser copy', async () => {
  localStorage.setItem(oldHistoryKey('managed', 'default'), JSON.stringify({ chats: [
    { id: a, title: 'Garden plan', turns: [turn('One', 1000), turn('Two', 2000)], model: { provider: 'openai', id: 'gpt-6' }, effort: 'high' },
    { id: b, title: '', turns: [{ question: 'Three', answer: 'Half a', error: 'The reply was interrupted.', at: 3000 }] },
  ] }))
  localStorage.setItem(oldHistoryKey('managed', 'fern'), JSON.stringify({ chats: [{ id: uuid(3), title: 'Seedlings', turns: [turn('Water?', 4000)] }] }))
  await importOldHistory('managed', agents)
  expect(server.chats().map(c => c.title)).toEqual(['Garden plan', 'New chat'])
  expect(server.chats()[0].messages.map(m => [m.role, m.text, m.at])).toEqual([
    ['user', 'One', 1000], ['assistant', 'Answer to One', 1000], ['user', 'Two', 2000], ['assistant', 'Answer to Two', 2000]])
  expect(server.chats()[0]).toMatchObject({ model: 'gpt-6', modelProvider: 'openai', effort: 'high' })
  expect(server.chats()[1].messages[1]).toMatchObject({ text: 'Half a', error: { message: 'The reply was interrupted.' } })
  expect(server.chats('fern')).toHaveLength(1)
  expect(localStorage.length).toBe(0)
  const imports = server.calls.filter(c => c.path.endsWith('import')).length
  await importOldHistory('managed', agents)
  expect(server.calls.filter(c => c.path.endsWith('import'))).toHaveLength(imports)
})

it('keeps the browser copy when the server fails or did not save every chat', async () => {
  const key = oldHistoryKey('managed', 'default')
  const saved = JSON.stringify({ chats: [{ id: a, title: 'One', turns: [turn('One', 1000)] }] })
  localStorage.setItem(key, saved)
  vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
  await importOldHistory('managed', agents)
  expect(localStorage.getItem(key)).toBe(saved)
  vi.stubGlobal('fetch', async (path: string) => Response.json(path.endsWith('import') ? { imported: 1 } : { chats: [] }))
  await importOldHistory('managed', agents)
  expect(localStorage.getItem(key)).toBe(saved)
})

it('keeps the question of a reply that was running when the page closed', async () => {
  const key = oldHistoryKey('managed', 'default')
  localStorage.setItem(key, JSON.stringify({ chats: [{ id: a, title: 'One', turns: [turn('One', 1000)] }] }))
  sessionStorage.setItem(key + '.pending', JSON.stringify({ sessionId: a, question: 'And two?', at: 2000 }))
  await importOldHistory('managed', agents)
  expect(server.chats()[0].messages.map(m => m.text)).toEqual(['One', 'Answer to One', 'And two?', ''])
  expect(sessionStorage.length).toBe(0)
})

it('moves what it can read and sets the rest aside', async () => {
  const key = oldHistoryKey('managed', 'default')
  const raw = JSON.stringify({ chats: [null, { id: 'not-an-id', turns: [turn('Lost?', 1)] }, { id: a, title: 'Kept', turns: [turn('One', 1000), null, { question: 7 }] }] })
  localStorage.setItem(key, raw)
  await importOldHistory('managed', agents)
  expect(server.chats().map(c => c.title)).toEqual(['Kept'])
  expect(localStorage.getItem(key)).toBeNull()
  expect(localStorage.getItem(key + '.unread')).toBe(raw)
})

it('gives a chat the same message IDs every time, and splits a long history', async () => {
  const chats = Array.from({ length: 5 }, (_, i) => ({ id: uuid(10 + i), title: 'Chat ' + i, turns: [turn('x'.repeat(90_000), 1000)] }))
  const raw = JSON.stringify({ chats })
  expect(readOldChats(raw)).toEqual(readOldChats(raw))
  expect(new Set(readOldChats(raw).flatMap(c => c.messages.map(m => m.id))).size).toBe(10)
  localStorage.setItem(oldHistoryKey('managed', 'default'), raw)
  await importOldHistory('managed', agents)
  expect(server.chats()).toHaveLength(5)
  expect(server.calls.filter(c => c.path.endsWith('import')).length).toBeGreaterThan(1)
})

it('reads nothing from nothing', () => {
  expect(readOldChats(null)).toEqual([])
  expect(readOldChats('{broken')).toEqual([])
})
