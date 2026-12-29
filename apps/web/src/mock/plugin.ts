import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { sampleRuntime } from './runtimeSample'
import { createMock, sampleData } from './server'

/** Answers /api/ from the mock server instead of a running Azaris. */
export function mockApi(): Plugin {
  // AZARIS_MOCK=fresh is a new computer: one agent with no name and no AI yet.
  const mock = createMock(process.env.AZARIS_MOCK === 'fresh' ? { configured: false, pace: 60 } : { ...sampleData(), runtime: sampleRuntime(Date.now()), learns: 'together', used: { plans: [
      { provider: 'chatgpt', agents: [{ id: 'default', name: 'Atlas', tokens: 1_840_000, chats: 23, share: 0.71 }, { id: 'fern', name: 'Fern', tokens: 612_000, chats: 9, share: 0.29 }] },
      { provider: 'claude-plan', agents: [{ id: 'fern', name: 'Fern', tokens: 304_000, chats: 4, share: 1 }] },
    ] }, voice: {}, pace: 60,
    settings: { plans: { 'claude-plan': { connected: true, mark: 'c', plan: 'Max' }, supergrok: { connected: true, account: 'alex@example.com' } } } })
  async function serve(req: IncomingMessage, res: ServerResponse, next: () => void) {
    if (!req.url?.startsWith('/api/')) return next()
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part)
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    const response = await mock.fetch(req.url, {
      method: req.method, headers: req.headers as Record<string, string>, signal: gone.signal,
      ...(parts.length && { body: /multipart|octet-stream/.test(req.headers['content-type'] ?? '') ? new Uint8Array(Buffer.concat(parts)) : Buffer.concat(parts).toString() }),
    })
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.flushHeaders()
    try { await response.body!.pipeTo(new WritableStream({ write: part => { res.write(part) } })) } catch { /* The page left. */ }
    res.end()
  }
  return {
    name: 'azaris-mock-api',
    configureServer: server => { server.middlewares.use(serve) },
    configurePreviewServer: server => { server.middlewares.use(serve) },
  }
}
