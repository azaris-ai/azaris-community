import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMock } from '../../mock/server'
import { openTerminal } from './session'

afterEach(() => { vi.unstubAllGlobals() })

const wait = async (check: () => boolean) => {
  for (const end = Date.now() + 3000; !check(); await new Promise(r => setTimeout(r, 5))) if (Date.now() > end) throw Error('Timed out waiting for ' + check)
}

async function open() {
  const server = createMock()
  const sent: string[] = []
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body && JSON.parse(init.body as string)
    if (body?.action === 'input') { sent.push(body.data); await new Promise(r => setTimeout(r, 20)) }
    return server.fetch(url, init)
  })
  let shown = ''
  const ended = vi.fn()
  const session = await openTerminal('default', { rows: 24, cols: 80, onData: data => { shown += new TextDecoder().decode(data) }, onEnd: ended })
  await wait(() => shown.includes('$ '))
  return { session, sent, ended, shown: () => shown }
}

describe('a terminal session', () => {
  it('sends keys in order, together when they come fast', async () => {
    const { session, sent, shown } = await open()
    for (const key of 'status\r') session.type(key)
    await wait(() => shown().includes('You typed status.'))
    expect(sent.join('')).toBe('status\r')
    expect(sent.length).toBeLessThan(7)
  })

  it('ends once when the prompt is left', async () => {
    const { session, ended } = await open()
    session.type('exit\r')
    await wait(() => ended.mock.calls.length > 0)
    session.close()
    expect(ended.mock.calls).toEqual([[undefined]])
  })

  it('closes with the page, without calling that an end', async () => {
    const { session, ended } = await open()
    session.close()
    await new Promise(r => setTimeout(r, 30))
    expect(ended).not.toHaveBeenCalled()
  })
})
