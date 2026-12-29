// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Message } from '../api/types'
import { uuid } from '../mock/server'
import { start, stop, until } from '../mock/testing'
import { chatSession, ChatSession, openQuestion, withStep } from './conversation'
import { findChat, startStore } from './store'

const id = uuid(1)
const long: Message[] = Array.from({ length: 120 }, (_, i) => ({ id: uuid(5000 + i), role: i % 2 ? 'assistant' : 'user', at: 1000 + i, text: 'm' + i }))
let server: ReturnType<typeof start>
let close = () => {}

async function begin(options: Parameters<typeof start>[0] = {}) {
  server = start({ pace: 12, ...options }) // slower than until looks, so no word is missed
  await startStore()
}
function open(chat = id, fresh = false) {
  const session = new ChatSession('default', chat, fresh)
  close = session.open()
  return session
}
const texts = (s: ChatSession) => s.get().messages.map(m => m.text)
beforeEach(() => { close = () => {} })
afterEach(() => { close(); stop() })

it('creates a chat with its first message, streams the reply and keeps it', async () => {
  await begin({ reply: () => ({ text: 'Hello there, friend.', steps: [{ label: 'Looked around' }] }) })
  const session = open(id, true)
  expect(session.get()).toMatchObject({ loaded: true, fresh: true })
  await session.send({ message: 'Hi\nthere' })
  expect(findChat('default', id)).toMatchObject({ title: 'Hi there', running: true, preview: 'Hi\nthere' })
  await until(() => session.get().live?.text)
  expect(session.get().live!.steps).toMatchObject([{ label: 'Looked around' }])
  await until(() => !session.get().live && session.get().messages.length === 2)
  expect(texts(session)).toEqual(['Hi\nthere', 'Hello there, friend.'])
  await until(() => findChat('default', id)?.running === false)
})

it('keeps what was just sent when the chat was read a moment earlier', async () => {
  await begin({ chats: { default: [{ id, title: 'Old', updatedAt: 1, messages: long.slice(0, 2) }] }, reply: () => ({ text: 'a b c d e f g h i j k l m n o p' }) })
  const session = open()
  await until(() => session.get().loaded)
  const sending = session.send({ message: 'New one' })
  await session.load()
  expect(texts(session)).toEqual(['m0', 'm1', 'New one'])
  await sending
  await until(() => session.get().live?.text)
  expect(texts(session)).toEqual(['m0', 'm1', 'New one'])
  await until(() => !session.get().live && session.get().messages.length === 4)
})

it('joins a reply that is already running, from its start', async () => {
  await begin({ reply: () => ({ text: 'One two three four five six seven eight nine ten.' }) })
  const first = open(id, true)
  await first.send({ message: 'Count' })
  await until(() => first.get().live?.text.includes('three'))
  close()
  const second = open()
  await until(() => second.get().live?.text)
  expect(second.get().live!.text).toMatch(/^One two/)
  await until(() => texts(second).at(-1)?.endsWith('ten.'))
})

it('queues while a reply runs, and sends the queue afterwards', async () => {
  await begin({ reply: m => ({ text: 'Re: ' + m + ' a b c d e f g' }) })
  const session = open(id, true)
  await session.send({ message: 'First' })
  await session.send({ message: 'Second' })
  await session.send({ message: 'Third' })
  expect(session.get().queue.map(q => q.text)).toEqual(['Second', 'Third'])
  await session.unqueue(session.get().queue[1].id)
  await until(() => texts(session).at(-1)?.startsWith('Re: Second') && !session.get().live)
  expect(texts(session)).toHaveLength(4)
  expect(session.get().queue).toEqual([])
})

it('shows what the next reply in the queue asks', async () => {
  await begin({ reply: m => m === 'Ask' ? { text: 'Done.', ask: { label: 'Run a command' } } : { text: 'a b c d e f g' } })
  const session = open(id, true)
  await session.send({ message: 'First' })
  await session.send({ message: 'Ask' })
  await until(() => session.get().live?.steps?.some(s => s.status === 'pending'))
  await new Promise(resolve => setTimeout(resolve, 50))
  expect(session.get().live?.steps).toMatchObject([{ status: 'pending' }])
})

it('stops a reply to send a queued message now', async () => {
  await begin({ reply: m => ({ text: m === 'Go' ? 'word '.repeat(500) : 'Short.' }) })
  const session = open(id, true)
  await session.send({ message: 'Go' })
  await session.send({ message: 'Instead' })
  await session.sendNow(session.get().queue[0].id)
  await until(() => texts(session).at(-1) === 'Short.')
  expect(session.get().messages[1].stopped).toBe(true)
})

it('waits for an answer, then goes on', async () => {
  await begin({ reply: () => ({ text: 'Done.', ask: { label: 'Run a command' } }) })
  const session = open(id, true)
  await session.send({ message: '/approve' })
  const step = await until(() => session.get().live?.steps?.find(s => s.status === 'pending'))
  await until(() => findChat('default', id)?.needsYou)
  await session.respond(step, 'once')
  await until(() => texts(session).at(-1) === 'Done.')
  expect(session.get().messages[1].steps).toMatchObject([{ status: 'answered', answer: 'once' }])
})

it('sends an answer that came too late as a message', async () => {
  await begin({ reply: m => m === 'Ask' ? { text: 'a b c d e f g h', ask: { kind: 'question', label: 'Which?' } } : { text: 'Re: ' + m } })
  const session = open(id, true)
  await session.send({ message: 'Ask' })
  const step = await until(() => openQuestion(session.get().live))
  const real = server.fetch
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/respond') vi.stubGlobal('fetch', real), await real(path, { ...init, body: JSON.stringify({ id: step.id, answer: 'Phone' }) })
    return real(path, init)
  })
  await session.send({ message: 'Late' })
  await until(() => texts(session).at(-1) === 'Re: Late')
})

it('lets go of a reply nobody is looking at, and picks it up again', async () => {
  await begin({ pace: 5, reply: () => ({ text: 'word '.repeat(60) + 'end' }) })
  const session = open(id, true)
  await session.send({ message: 'Go' })
  await until(() => session.get().live?.text)
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  const seen = session.get().live!.text
  await new Promise(resolve => setTimeout(resolve, 60))
  expect(session.get().live!.text).toBe(seen)
  hidden.mockReturnValue(false)
  document.dispatchEvent(new Event('visibilitychange'))
  await until(() => session.get().live!.text.length > seen.length)
  hidden.mockReturnValue(true)
  document.dispatchEvent(new Event('visibilitychange'))
  await until(() => texts(session).at(-1)?.endsWith('end') && !session.get().live)
  expect(texts(session)).toHaveLength(2)
})

it('takes back a message the server refused, and the chat it would have made', async () => {
  await begin({ chats: { default: [{ id, title: 'One', preview: 'before', messages: long.slice(0, 2) }] } })
  const session = open()
  await until(() => session.get().loaded)
  vi.stubGlobal('fetch', async () => Response.json({ error: 'No room.' }, { status: 429 }))
  await expect(session.send({ message: 'Hello' })).rejects.toThrow('No room.')
  expect(texts(session)).toEqual(['m0', 'm1'])
  expect(findChat('default', id)?.preview).toBe('before')
  close()
  const blank = open(uuid(2), true)
  await expect(blank.send({ message: 'Hello' })).rejects.toThrow('No room.')
  expect(blank.get()).toMatchObject({ fresh: true, messages: [] })
  expect(findChat('default', uuid(2))).toBeUndefined()
})

it('reads a long chat a page at a time and keeps what was read', async () => {
  await begin({ chats: { default: [{ id, title: 'Long', messages: long }] } })
  const session = open()
  await until(() => session.get().loaded)
  expect(session.get()).toMatchObject({ more: true })
  expect(session.get().messages).toHaveLength(50)
  await session.loadMore()
  await session.load()
  expect(session.get().messages[0].text).toBe('m20')
  await session.loadMore()
  await session.loadMore()
  expect(texts(session)).toEqual(long.map(m => m.text))
  expect(session.get().more).toBe(false)
})

it('keeps unsent text on the server, and that of a new chat here', async () => {
  await begin({ chats: { default: [{ id, title: 'One', messages: long.slice(0, 2) }] } })
  open(uuid(2), true).saveDraft('only here')
  close()
  const reloaded = open(uuid(2))
  await until(() => reloaded.get().loaded)
  expect(reloaded.get()).toMatchObject({ fresh: true, draft: 'only here' })
  reloaded.saveDraft('')
  close()
  expect(chatSession('default', uuid(2), true).get().draft).toBe('')
  const session = open()
  await until(() => session.get().loaded)
  session.saveDraft('half a thought')
  await until(() => server.chats()[0].draft === 'half a thought')
  expect(server.chats()).toHaveLength(1)
  close()
  const later = open()
  await until(() => later.get().draft === 'half a thought')
})

it('follows a chat that another browser writes in', async () => {
  await begin({ chats: { default: [{ id, title: 'One', messages: long.slice(0, 2) }] } })
  const session = open()
  await until(() => session.get().loaded && server.calls.some(c => c.path === '/api/events'))
  await server.fetch('/api/chat', { method: 'POST', headers: { 'X-Azaris-Agent': 'default' }, body: JSON.stringify({ sessionId: id, turnId: uuid(9), message: 'From my phone' }) })
  await until(() => texts(session).at(-1) === 'You said: From my phone')
  expect(texts(session).at(-2)).toBe('From my phone')
})

it('says when a chat can’t be loaded, and treats an unknown one as new', async () => {
  await begin()
  const unknown = open()
  await until(() => unknown.get().loaded)
  expect(unknown.get().fresh).toBe(true)
  close()
  vi.stubGlobal('fetch', async () => new Response('', { status: 500 }))
  const broken = open(uuid(2))
  await until(() => broken.get().error)
  expect(broken.get().loaded).toBe(false)
})

it('updates a step in place and keeps recent chats in memory', () => {
  const step = { id: 's', kind: 'tool' as const, label: 'Search', status: 'running' as const, at: 1 }
  expect(withStep(withStep([], step), { ...step, status: 'done' })).toEqual([{ ...step, status: 'done' }])
  expect(chatSession('default', 'x')).toBe(chatSession('default', 'x'))
})
