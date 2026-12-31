// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetAccountForTests } from '../../app/account'
import { getState, startStore } from '../../app/store'
import { Frame } from '../../frame/Frame'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import type { MockOptions } from '../../mock/server'
import { readProgress, saveProgress, startingStep } from './firstRun'

let server: ReturnType<typeof start>
async function open(options: MockOptions = {}) {
  server = start(options)
  window.history.replaceState(null, '', '/')
  await startStore()
  render(<Frame/>)
}
beforeEach(() => localStorage.clear())
afterEach(() => { unmount(); stop(); resetAccountForTests() })
const fresh: MockOptions = { configured: false }
const dialog = () => document.querySelector('[role=dialog] h2')?.textContent
const heading = () => document.querySelector('.ob h1')?.textContent

it('goes from a name to a connected agent that speaks first, then the two windows once', async () => {
  await open(fresh)
  await until(() => heading() === 'Name your agent')
  await type(find('Agent name')!, 'Maple')
  await click('Green')
  await click('Create Maple')
  await until(() => heading() === 'Which AI do you already pay for?')
  expect(server.agents()[0]).toMatchObject({ name: 'Maple', color: '#22c55e' })
  await until(() => page.textContent?.includes('No plan?'))
  await click('Use an API key')
  await click('Claude')
  await type(find('API key')!, 'sk-ant-example-key')
  await click('Connect')
  // It stays for another plan. The agent starts meanwhile.
  await until(() => page.textContent?.includes('Maple is starting on your Claude key.'))
  await click('Continue')
  // The mock comes up at once, so the waiting page is already over.
  await until(() => dialog() === 'Where do you want to text Maple?')
  expect(server.calls.find(c => c.path === '/api/setup' && c.body)?.body).toMatchObject({ provider: 'anthropic', apiKey: 'sk-ant-example-key' })
  await until(() => getState().chats.default?.[0]?.preview.startsWith('Hey, I’m Maple.'))
  expect(server.calls.filter(c => c.path === '/api/chats/welcome')).toHaveLength(1)
  await click('Skip for now')
  await until(() => dialog() === 'What should Maple work with?')
  await click('Skip for now')
  await until(() => dialog() === 'Create a free account?')
  await click(/^(Skip and finish|Finish)/)
  await until(() => !document.querySelector('[role=dialog]'))
  expect(readProgress()).toEqual({ step: 'done' })
  expect(server.calls.filter(c => c.path === '/api/account' && c.body)).toEqual([])
})

it('signs in from the last window, and leaves it out where there is nothing to ask', async () => {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null)
  saveProgress('account')
  await open()
  saveProgress('account')
  unmount()
  render(<Frame/>)
  await until(() => dialog() === 'Create a free account?')
  await click('Create account or sign in')
  await until(() => dialog() === 'You’re signed in')
  expect(opened).toHaveBeenCalledWith('https://azaris.ai/desktop/signin?s=mock', '_blank', 'noopener,noreferrer')
  await click('Finish')
  expect(readProgress()).toEqual({ step: 'done' })
  opened.mockRestore()
  unmount(); stop(); resetAccountForTests()
  for (const account of [{ available: false }, { email: 'owner@example.com' }]) {
    localStorage.clear()
    saveProgress('account')
    await open({ account })
    saveProgress('account')
    unmount()
    render(<Frame/>)
    await until(() => readProgress()?.step === 'done')
    expect(dialog()).toBeUndefined()
    unmount(); stop(); resetAccountForTests()
  }
})

it('opens an app’s card over the window, and hands a search to the other one', async () => {
  saveProgress('tools')
  await open()
  saveProgress('tools')
  unmount()
  render(<Frame/>)
  await until(() => dialog() === 'What should Atlas work with?')
  await until(() => document.querySelector('[data-tile=notion]'))
  // Twelve to begin with. The rest is a click or a search away.
  expect([...document.querySelectorAll('[data-tile]')].slice(0, 2).map(t => t.getAttribute('data-tile'))).toEqual(['google_workspace', 'm365'])
  expect(document.querySelector('[data-tile=sentry]')).toBeNull()
  await click(document.querySelector<HTMLElement>('[data-tile=notion]')!)
  await until(() => document.querySelectorAll('[role=dialog]').length === 2)
  await click('Close', document.querySelectorAll('[role=dialog]')[1])
  await type(find('Search apps')!, 'telegram')
  await click(/^Go to Ways to talk/)
  await until(() => dialog() === 'Where do you want to text Atlas?')
})

it('says why an agent could not start and tries again', async () => {
  await open({ connected: false, settings: { setup: { default: { state: 'error', error: 'The model turned the key down.', provider: 'anthropic' } } } })
  unmount()
  saveProgress('start')
  render(<Frame/>)
  await until(() => heading() === 'Couldn’t start Atlas')
  await until(() => page.textContent?.includes('The model turned the key down.'))
  await click('Try again')
  await until(() => server.calls.some(c => c.path === '/api/agent/power' && c.body?.action === 'restart'))
})

it('imports before the AI question', async () => {
  await open(fresh)
  await until(() => heading() === 'Name your agent')
  await click('Bring it over')
  await click('Create Azaris')
  await until(() => heading() === 'Bring your agent over to Azaris')
  await click('I’ll do this later')
  await until(() => heading() === 'Which AI do you already pay for?')
  await click('Go back to step 1')
  await until(() => heading() === 'Name your agent')
})

it('asks a later agent without an AI in the chat pane, and keeps a chat that is there', async () => {
  const agents = [{ id: 'default', name: 'Atlas', color: '#3868ee' }, { id: 'fern', name: 'Fern', color: '#22c55e' }]
  const none = { configured: false, provider: '', model: '', state: 'unconfigured' as const }
  await open({ agents, connected: false, settings: { setup: { fern: none, default: none } }, chats: { default: [{ title: 'Old chat', messages: [{ id: 'a', role: 'user', at: 1, text: 'Hello there' }] }] } })
  await until(() => page.textContent?.includes('it needs an AI model first'))
  expect(page.textContent).toContain('Hello there')
  const { openAgent } = await import('../../app/openChat')
  openAgent('fern')
  await until(() => page.querySelector('.ob-pane')?.textContent?.includes('Fern thinks with your plan'))
})

it('starts only for a fresh main agent and goes on where it was left', () => {
  const at = { managed: true, configured: false, agentId: 'default', used: false }
  expect(startingStep(at)).toBe('agent')
  expect(startingStep({ ...at, used: true })).toBeUndefined()
  expect(startingStep({ ...at, configured: true })).toBeUndefined()
  expect(startingStep({ ...at, agentId: 'other' })).toBeUndefined()
  expect(startingStep({ ...at, managed: false })).toBeUndefined()
  saveProgress('model')
  expect(startingStep({ ...at, configured: true })).toBe('start')
  saveProgress('start')
  expect(startingStep(at)).toBe('model')
  for (const step of ['channels', 'tools', 'account', 'done'] as const) {
    saveProgress(step)
    expect(startingStep(at)).toBeUndefined()
  }
  // What the last release saved.
  localStorage.setItem('azaris.community.onboarding', JSON.stringify({ step: 'task', job: 'code' }))
  expect(startingStep({ ...at, configured: true })).toBe('start')
  localStorage.setItem('azaris.community.onboarding', JSON.stringify({ step: 'done', job: '' }))
  expect(startingStep(at)).toBeUndefined()
})

const counted = () => server.calls.filter(c => c.path === '/api/count' && c.body).map(c => c.body)

it('says in the first step that this workspace is counted, and turns that off', async () => {
  await open({ ...fresh, count: { shown: false } })
  await until(() => page.textContent?.includes('one anonymous message a day'))
  await until(() => counted().length)
  expect(counted()).toEqual([{ shown: true }])
  await click('Turn it off')
  await until(() => page.textContent?.includes('count is off'))
  expect(counted().at(-1)).toEqual({ on: false, shown: true })
})

it('says nothing where nothing is counted', async () => {
  await open({ ...fresh, count: { shown: false, never: true } })
  await until(() => server.calls.some(c => c.path === '/api/count') && heading() === 'Name your agent')
  expect(page.textContent).not.toContain('anonymous')
  expect(counted()).toEqual([])
})
