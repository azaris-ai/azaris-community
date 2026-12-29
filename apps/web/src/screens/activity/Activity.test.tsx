// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { click, page, render, start, stop, unmount, until } from '../../mock/testing'
import { resetStoreForTests } from '../../app/store'
import { Activity } from './Activity'
import type { Session } from './sessions'

afterEach(() => { unmount(); stop() })

const now = Date.now()
const session = (from: Partial<Session>): Session => ({ id: 'a', source: 'web', title: '', startedAt: now, activeAt: now, input: 0, output: 0, cost: null, ...from })
const sessions = [
  session({ id: 'a', title: 'Sync notes', model: 'gpt-6-luna', input: 900, output: 100, cost: 0.02 }),
  session({ id: 'b', source: 'subagent', parent: 'a', title: 'Read', model: 'gpt-6-luna', input: 400, output: 100, cost: 0.01, activeAt: now - 1 }),
  session({ id: 'c', source: 'telegram', title: 'Hello', activeAt: now - 2 }),
  session({ id: 'd', source: 'routine', routine: 'Briefing', title: 'Briefing', activeAt: now - 3, input: 50 }),
  session({ id: 'e', source: 'draft', title: 'A draft', activeAt: now - 4, input: 50 }),
]

describe('sessions', () => {
  it('lists every channel, and reads one', async () => {
    start({ runtime: { default: { sessions, entries: { a: [{ role: 'user', text: 'Summarize it' }, { role: 'tool', tool: 'read_file', text: '' }] } } } })
    render(<Activity agent="default" name="Atlas"/>)
    const rows = () => [...page.querySelectorAll<HTMLElement>('aside li')]
    await until(() => rows()[0]?.textContent)
    // A sub-agent is under what started it, and counts towards its use.
    expect(rows().map(r => r.textContent)).toEqual([
      expect.stringMatching(/^Web.*Sync notes\+1 sub-agent1\.5k tok\$0\.03gpt-6-luna$/), expect.stringMatching(/^Sub-agent.*Read/),
      expect.stringMatching(/^Telegram.*Hello/), expect.stringMatching(/^Scheduled.*Briefing/),
    ])
    await click('Collapse')
    expect(rows()).toHaveLength(3)
    expect([...page.querySelectorAll('aside button[aria-pressed]')].map(b => b.textContent)).toEqual(['All4', 'Web1', 'Scheduled1', 'Sub-agent1', 'Telegram1'])
    await click('Telegram1')
    expect(rows()).toHaveLength(1)
    await click('All4')
    await click(/Sync notes/)
    await until(() => page.querySelector('main')!.textContent!.includes('Summarize it'))
    expect(page.querySelector('main')!.textContent).toContain('tool · read_file')
    expect(page.querySelector('main')!.textContent).toContain('(no text content)')
  })
})
