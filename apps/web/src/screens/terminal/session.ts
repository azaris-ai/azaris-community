import { post, stream } from '../../api/client'

export type TerminalSession = {
  /** Send what was typed. Keys arrive in the order they were pressed. */
  type: (text: string) => void
  resize: (rows: number, cols: number) => void
  close: () => void
}

const bytes = (base64: string) => Uint8Array.from(atob(base64), c => c.charCodeAt(0))

/** Open a Hermes prompt on the agent's own computer. It ends with this page. */
export async function openTerminal(agent: string, { rows, cols, onData, onEnd }: {
  rows: number; cols: number; onData: (data: Uint8Array) => void; onEnd: (error?: Error) => void
}): Promise<TerminalSession> {
  const { id } = await post<{ id: string }>('/api/terminal', { action: 'start', rows, cols }, { agent })
  const over = new AbortController()
  let typed = '', size: { rows: number; cols: number } | undefined, sending = false

  function end(error?: Error) {
    if (over.signal.aborted) return
    over.abort()
    onEnd(error)
  }

  // One request at a time. What is typed meanwhile goes with the next one.
  async function send() {
    if (sending) return
    sending = true
    try {
      while ((typed || size) && !over.signal.aborted) {
        if (size) {
          const next = size
          size = undefined
          await post('/api/terminal', { action: 'resize', id, ...next }, { agent })
        } else {
          const data = typed.slice(0, 4000)
          typed = typed.slice(data.length)
          await post('/api/terminal', { action: 'input', id, data }, { agent })
        }
      }
    } catch (error) { end(error as Error) }
    sending = false
  }

  let ended = false
  stream<{ data?: string; ended?: boolean }>('/api/terminal?id=' + encodeURIComponent(id), event => {
    if (event.data) onData(bytes(event.data))
    if (event.ended) { ended = true; end() }
  }, { agent, signal: over.signal })
    .then(() => { if (!ended) end(Error('The terminal connection failed.')) }, error => end(error))

  return {
    type(text) { typed += text; void send() },
    resize(rows, cols) { size = { rows, cols }; void send() },
    close() {
      if (over.signal.aborted) return
      over.abort()
      post('/api/terminal', { action: 'close', id }, { agent }).catch(() => { /* It ends without a reader too. */ })
    },
  }
}
