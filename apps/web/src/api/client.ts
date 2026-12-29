import type { Mode } from './types'

// Which agent a request is for. Read it when the request starts, so a switch
// can never move a send or a save that is already on its way.
let current = 'default'
let mode: Mode | undefined

export const setRequestAgent = (id: string) => { current = id }
export const setRequestMode = (value: Mode | undefined) => { mode = value }

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: Record<string, unknown>) { super(message) }
}

type Options = Omit<RequestInit, 'body'> & { agent?: string }

/** Fetch from this server. Every request names its agent and workspace. */
export function agentFetch(path: string, { agent = current, ...init }: RequestInit & { agent?: string } = {}) {
  if (!path.startsWith('/api/')) throw Error('Expected a local API path.')
  return reach(path, {
    ...init,
    headers: { ...init.headers, 'X-Azaris-Agent': agent, ...(mode ? { 'X-Azaris-Workspace': mode } : {}) },
  })
}

async function reach(path: string, init: RequestInit) {
  try { return await fetch(path, init) }
  catch (error) {
    // The browser's own words for no answer are "Failed to fetch".
    throw error instanceof Error && error.name === 'TypeError' ? Error('Can’t reach Azaris. Check that it is running.', { cause: error }) : error
  }
}

async function json<T>(response: Response): Promise<T> {
  const data = await response.json().catch(error => {
    // Cut off by the page itself. That is no answer, not an empty one.
    if (error instanceof Error && error.name === 'AbortError') throw error
  })
  if (!response.ok) throw new ApiError(typeof data?.error === 'string' ? data.error : 'Something went wrong. Try again.', response.status, data)
  return data as T
}

export const get = async <T>(path: string, options: Options = {}) =>
  json<T>(await agentFetch(path, { cache: 'no-store', ...options }))

export const post = async <T = unknown>(path: string, body: object = {}, options: Options = {}) =>
  json<T>(await agentFetch(path, {
    method: 'POST', ...options, headers: { 'Content-Type': 'application/json', ...options.headers }, body: JSON.stringify(body),
  }))

/** Read server-sent events until the stream ends. Resolves when it closes. */
export async function stream<T>(path: string, onEvent: (event: T) => void, { signal, agent, onOpen }: { signal: AbortSignal; agent?: string; onOpen?: () => void }) {
  const response = await agentFetch(path, { agent, signal, cache: 'no-store', headers: { Accept: 'text/event-stream' } })
  if (!response.ok || !response.body) return json<void>(response)
  onOpen?.()
  await readEvents(response.body, onEvent)
}

// Events can span any byte boundary, including inside one character.
export async function readEvents<T>(body: ReadableStream<Uint8Array>, onEvent: (event: T) => void) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5)).join('\n')
        if (data.trim()) onEvent(JSON.parse(data))
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
