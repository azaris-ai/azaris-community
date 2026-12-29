import { afterEach, expect, it, vi } from 'vitest'
import { agentFetch, get, post, readEvents, setRequestAgent, setRequestMode, stream } from './client'

afterEach(() => {
  setRequestAgent('default')
  vi.unstubAllGlobals()
})

it('names the agent and workspace of each request, as they were when it started', async () => {
  const seen: Headers[] = []
  vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => {
    seen.push(new Headers(init.headers))
    return Response.json({ ok: true })
  }))
  setRequestMode('managed')
  setRequestAgent('first')
  const first = post('/api/chat', { message: 'hello' })
  setRequestAgent('second')
  await get('/api/status')
  await get('/api/chats', { agent: 'third' })
  await first
  expect(seen.map(h => h.get('X-Azaris-Agent'))).toEqual(['first', 'second', 'third'])
  expect(seen.every(h => h.get('X-Azaris-Workspace') === 'managed')).toBe(true)
  expect(seen[0].get('Content-Type')).toBe('application/json')
})

it('refuses addresses outside this server', () => {
  expect(() => agentFetch('https://example.com/api/setup')).toThrow('local API')
})

it('throws the server’s own words, with the status', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ error: 'This chat no longer exists.' }, { status: 404 }))
  await expect(get('/api/chats?id=x')).rejects.toMatchObject({ message: 'This chat no longer exists.', status: 404 })
  vi.stubGlobal('fetch', async () => new Response('<html>', { status: 502 }))
  await expect(stream('/api/events', vi.fn(), { signal: new AbortController().signal })).rejects.toMatchObject({ status: 502 })
})

it('says in plain words that nothing answered', async () => {
  vi.stubGlobal('fetch', async () => { throw TypeError('Failed to fetch') })
  await expect(get('/api/status')).rejects.toThrow('Can’t reach Azaris. Check that it is running.')
})

it('reads events split at any byte, with comments and either line ending', async () => {
  const bytes = new TextEncoder().encode(': ping\r\n\r\ndata: {"type":"delta",\r\ndata: "text":"🌙"}\r\n\r\ndata:{"type":"done"}\n\ndata: {"type":"cut off"}')
  const seen: unknown[] = []
  await readEvents(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }), event => seen.push(event))
  expect(seen).toEqual([{ type: 'delta', text: '🌙' }, { type: 'done' }])
})
