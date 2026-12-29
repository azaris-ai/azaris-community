import { post, stream } from '../../api/client'

// The agent's browser, as services/local/browser.go sends it.

export type BrowserTab = { id: string; title: string; url: string; active?: boolean }
export type LiveMessage =
  | { type: 'view'; id: string }
  | { type: 'frame'; data: string; width: number; height: number }
  | { type: 'tabs'; tabs?: BrowserTab[]; following?: boolean }
  | { type: 'health'; state: string }
  | { type: 'error'; message: string }
  /** A page's question. No kind: it was answered. */
  | { type: 'dialog'; kind?: string; message?: string; value?: string }
  /** A dropdown's list, for this side to draw. */
  | { type: 'select'; options?: { label: string; disabled?: boolean }[]; index?: number }
  | { type: 'closed' }

export type Input = { type: string; event?: string; deltaX?: number; deltaY?: number; [key: string]: unknown }
export type LiveBrowser = { send: (input: Input) => void; close: () => void }

/** What was typed in the address field: an address, or words to look up. */
export function toAddress(typed: string) {
  const text = typed.trim()
  if (/^https?:\/\//i.test(text) || /^(localhost|[^\s/?#]+\.[^\s/?#.]+)(:\d+)?([/?#]\S*)?$/i.test(text)) return text
  return 'https://duckduckgo.com/?q=' + encodeURIComponent(text)
}

/** What was done while a request was on its way goes with the next one. Of
 * where the mouse was only the last matters, and turns of the wheel add up. */
export function queue(waiting: Input[], next: Input) {
  const last = waiting.at(-1)
  if (last?.type === 'mouse' && next.type === 'mouse' && last.event === next.event) {
    if (next.event === 'mouseMoved') return void (waiting[waiting.length - 1] = next)
    if (next.event === 'mouseWheel') {
      waiting[waiting.length - 1] = { ...next, deltaX: (last.deltaX ?? 0) + (next.deltaX ?? 0), deltaY: (last.deltaY ?? 0) + (next.deltaY ?? 0) }
      return
    }
  }
  waiting.push(next)
}

/** Show an agent's browser, starting it if it isn't running. */
export function openBrowser(agent: string, onMessage: (message: LiveMessage) => void, onEnd: (error?: Error) => void): LiveBrowser {
  const over = new AbortController()
  let view = '', waiting: Input[] = [], sending = false

  function end(error?: Error) {
    if (over.signal.aborted) return
    over.abort()
    onEnd(error)
  }

  async function send() {
    if (sending || !view) return
    sending = true
    try {
      while (waiting.length && !over.signal.aborted) {
        const input = waiting.splice(0, 50)
        await post('/api/browser', { action: 'input', view, input }, { agent })
      }
    } catch (error) { end(error as Error) }
    sending = false
  }

  stream<LiveMessage>('/api/browser/view', message => {
    if (over.signal.aborted) return
    if (message.type === 'view') { view = message.id; void send() }
    else if (message.type === 'closed') end()
    else onMessage(message)
  }, { agent, signal: over.signal }).then(() => end(Error('The connection to the browser was lost.')), error => end(error))

  return {
    send(input) { queue(waiting, input); void send() },
    close: () => over.abort(),
  }
}
