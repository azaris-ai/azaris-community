// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { startStore } from '../../app/store'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import type { MockOptions } from '../../mock/server'
import MemoriesScreen from '.'

let server: ReturnType<typeof start>
async function open(options: MockOptions = {}) {
  server = start({ agents: [{ id: 'default', name: 'Atlas', color: '#3868ee' }], ...options })
  await startStore()
  render(<MemoriesScreen/>)
}
const says = (text: string) => until(() => page.textContent!.includes(text))
const notes = () => [...page.querySelectorAll('li p.whitespace-pre-wrap')].map(p => p.textContent)
const posts = (path: string) => server.calls.filter(c => c.path === path && c.method === 'POST').map(c => c.body)
afterEach(() => { unmount(); stop() })

it('shows the notes, how full they are and what changed, and takes a change back', async () => {
  await open()
  await says('Recent changes2')
  expect(notes()).toEqual(['Sam runs the Willow Creek Garden Co-op.', 'Sam prefers short answers.', 'Share the action list first.', 'Use plain language and keep deadlines visible.', 'The spring plant sale is Saturday, April 12.'])
  expect(page.querySelector('[role=progressbar]')!.getAttribute('aria-label')).toBe('About you: 68 of 3,000 characters')
  await click('Undo')
  await until(() => !notes().includes('The spring plant sale is Saturday, April 12.'))
  await click('Clear this change')
  await until(() => !page.textContent!.includes('Recent changes'))
  expect(posts('/api/memory-changes')).toEqual([{ id: 'c3', action: 'undo' }, { id: 'c2', action: 'dismiss' }])
  await click('Older changes (3)')
  await says('Undone')
  expect(find(/^Learned/)).toBeUndefined()
})

it('finds and forgets what was learned', async () => {
  await open({ learns: true })
  await says('Said 1 other way since')
  await click('Show')
  await click('Forget this version')
  await until(() => !page.textContent!.includes('Said 1 other way'))
  await type(find('Search what Atlas learned')!, 'sundays')
  await until(() => page.querySelectorAll('[aria-label="Forget this memory"]').length === 1)
  await click('Forget this memory')
  await says('Remove for Atlas?')
  await click('Remove')
  await says('No memories match.')
  await type(find('Search what Atlas learned')!, '')
  await click('Forget everything')
  await click('Remove')
  await says('Nothing yet. Atlas records something')
  expect(posts('/api/local-memory')).toEqual([{ forget: 'f4' }, { forget: 'f3' }, { clear: true }])
})

it('shows what all agents know, and can be switched off', async () => {
  await open({ learns: 'together' })
  await says('What your agents know5')
  await says('Only Atlas')
  await says('All your agents')
  await click('Forget this memory')
  await says('Remove for Atlas?')
  await click('Cancel')
  await click('Learn from my chats')
  await says('Your agents learn nothing new')
  expect(find('Learn from my chats')!.getAttribute('aria-checked')).toBe('false')
  await click('Forget everything')
  await says('Forget everything your agents know about you?')
  await click('Remove')
  await says('Nothing new is kept while learning is off.')
  expect(posts('/api/local-memory')).toEqual([{ on: false }, { clear: true }])
})

it('says when nothing is written', async () => {
  await open({ agents: [{ id: 'fern', name: 'Fern', color: '#22c55e' }] })
  await says('Nothing written yet. Fern adds a note when something is worth keeping.')
})

it('keeps what it could read when one part fails, and calls no notebook empty that it never read', async () => {
  const failing = (path: string) => {
    const real = fetch
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => String(input).startsWith(path) ? Promise.resolve(Response.json({ error: 'Try again.' }, { status: 500 })) : real(input, init))
  }
  server = start({ agents: [{ id: 'default', name: 'Atlas', color: '#3868ee' }], learns: true })
  failing('/api/memory-changes')
  await startStore()
  render(<MemoriesScreen/>)
  await until(() => !!page.querySelector('[role=alert]'))
  expect(notes()).toContain('Sam prefers short answers.')
  unmount(); stop()

  server = start({ agents: [{ id: 'default', name: 'Atlas', color: '#3868ee' }], learns: true })
  failing('/api/files')
  await startStore()
  render(<MemoriesScreen/>)
  await until(() => !!page.querySelector('[role=alert]'))
  expect(page.querySelectorAll('[aria-label="Forget this memory"]').length).toBeGreaterThan(0)
  expect(page.textContent).not.toContain('Nothing written yet')
})
