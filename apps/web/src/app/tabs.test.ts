// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inOneTab, takeRoom } from './tabs'

/** Web Locks, as far as tabs.ts uses them. */
function fakeLocks() {
  type Waiting = { grant: () => void; reject: (error: Error) => void }
  const held = new Map<string, Waiting>(), queues = new Map<string, Waiting[]>()
  return {
    held,
    request: (name: string, options: any, work: any = options) => new Promise<any>((resolve, reject) => {
      const waiting: Waiting = {
        reject,
        async grant() {
          held.set(name, waiting)
          try { resolve(await work({ name })) } catch (error) { reject(error) }
          if (held.get(name) !== waiting) return
          held.delete(name)
          queues.get(name)?.shift()?.grant()
        },
      }
      if (options.steal) { held.get(name)?.reject(new DOMException('Stolen', 'AbortError')); void waiting.grant() }
      else if (!held.has(name)) void waiting.grant()
      else if (options.ifAvailable) resolve(work(null))
      else {
        const queue = queues.get(name) ?? []
        queues.set(name, [...queue, waiting])
        options.signal?.addEventListener('abort', () => {
          queues.set(name, queues.get(name)!.filter(w => w !== waiting))
          reject(new DOMException('Aborted', 'AbortError'))
        })
      }
    }),
  }
}

let locks: ReturnType<typeof fakeLocks>
let tabs: AbortController[] = []
beforeEach(() => { vi.stubGlobal('navigator', { locks: locks = fakeLocks() }) })
afterEach(() => {
  tabs.forEach(tab => tab.abort())
  tabs = []
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** A tab, with what it heard and what it says while it leads. */
function openTab() {
  const closed = new AbortController(), heard: string[] = []
  const tab = { heard, close: () => closed.abort(), say: undefined as undefined | ((word: string) => void) }
  tabs.push(closed)
  inOneTab<string>('test', closed.signal, (say, signal) => new Promise(resolve => {
    tab.say = say
    signal.addEventListener('abort', () => { tab.say = undefined; resolve() })
  }), word => heard.push(word))
  return tab
}

it('reads for all tabs in one of them, and hands over when it closes', async () => {
  const [a, b, c] = [openTab(), openTab(), openTab()]
  await vi.waitFor(() => expect(a.say).toBeTruthy())
  expect(b.say ?? c.say).toBeUndefined()
  a.say!('one')
  await vi.waitFor(() => expect([b.heard, c.heard]).toEqual([['one'], ['one']]))
  a.close()
  await vi.waitFor(() => expect(b.say).toBeTruthy())
  b.say!('two')
  await vi.waitFor(() => expect(c.heard).toEqual(['one', 'two']))
  expect(a.heard).toEqual([])
})

it('takes over from a tab that holds the lock but no longer answers', async () => {
  void locks.request('azaris.community.test', {}, () => new Promise(() => {})).catch(() => {})
  const a = openTab()
  await new Promise(resolve => setTimeout(resolve, 100))
  expect(a.say).toBeUndefined()
  await vi.waitFor(() => expect(a.say).toBeTruthy(), 4000)
})

it('leaves a tab that answers alone', async () => {
  const a = openTab(), b = openTab()
  await new Promise(resolve => setTimeout(resolve, 2300))
  expect(a.say).toBeTruthy()
  expect(b.say).toBeUndefined()
})

it('has room for three replies at a time', async () => {
  const rooms = [await takeRoom(), await takeRoom(), await takeRoom()]
  expect(rooms.every(Boolean)).toBe(true)
  expect(await takeRoom()).toBeUndefined()
  rooms[1]!()
  await vi.waitFor(async () => expect(await takeRoom()).toBeTruthy())
})
