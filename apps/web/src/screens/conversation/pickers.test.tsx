// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import type { Status } from '../../api/types'
import { startStore, useStatus } from '../../app/store'
import { uuid, type MockOptions } from '../../mock/server'
import { click, find, page, press, render, start, stop, type, unmount, until } from '../../mock/testing'
import { Conversation } from './Conversation'

// The shared model and effort buttons, on this app's own server.

const id = uuid(1)
const model = (id: string, name: string, vendor: string, provider: string, source: string, extra = {}) =>
  ({ id, name, vendor, provider, source, reasoning: true, ...extra })
const list = { provider: 'openai', model: 'gpt-6.2-sol', effort: '', models: [
  model('gpt-6.2-sol', 'GPT-6.2 Sol', 'openai', 'openai', 'OpenAI key', { cost: '$$', input: 2, output: 10, contextK: 1050, maxEffort: true }),
  model('gpt-6-luna', 'GPT-6 Luna', 'openai', 'openai', 'OpenAI key'),
  model('claude-opus-5-6', 'Claude Opus 5.6', 'anthropic', 'claude-plan', 'Claude plan'),
] }

function Page() {
  const status = useStatus()
  return status ? <Conversation agent="default" id={id} name="Atlas" status={status as Status}/> : null
}
async function show(options: MockOptions = {}) {
  const server = start({ mode: 'managed', models: list, ...options })
  await startStore()
  render(<Page/>)
  await until(() => find('Message'))
  return server
}
const saved = { chats: { default: [{ id, title: 'One', messages: [{ id: uuid(2), role: 'user' as const, at: 1, text: 'Hi' }, { id: uuid(3), role: 'assistant' as const, at: 2, text: 'Hello', model: 'gpt-6.2-sol' }] }] } }
const chosen = () => find(/^Choose model ·/)?.getAttribute('aria-label')
const row = (name: string) => until(() => document.querySelector<HTMLElement>(`[role=option][aria-label="${name}"]`))
const names = () => [...document.querySelectorAll('[role=option]')].map(el => el.getAttribute('aria-label'))
afterEach(() => { unmount(); stop() })

it('switches the agent with one request and no key', async () => {
  const server = await show({ ...saved, reply: () => ({ text: 'Hello again', model: 'claude-opus-5-6' }) })
  await click(/^Choose model · GPT-6.2 Sol/)
  await row('Claude Opus 5.6')
  expect(names()).toEqual(['GPT-6.2 Sol', 'GPT-6 Luna', 'Claude Opus 5.6'])
  await click(await row('Claude Opus 5.6'))
  await until(() => chosen() === 'Choose model · Claude Opus 5.6')
  const posts = server.calls.filter(c => c.path === '/api/setup' && c.method === 'POST')
  expect(posts.map(c => c.body)).toEqual([{ provider: 'claude-plan', model: 'claude-opus-5-6', apiKey: '' }])
  // It shows where the first message on it stands.
  const line = () => page.querySelector('[data-transcript]')!.textContent!.match(/Switched to [\w. ]+?(?=And)/)?.[0]
  await type(find('Message')!, 'And now?')
  await press(find('Message')!, 'Enter')
  await until(() => line() === 'Switched to Claude Opus 5.6')
  await until(() => page.textContent!.includes('Hello again'))
  expect(line()).toBe('Switched to Claude Opus 5.6')
})

it('goes on with the old model until the agent has restarted', async () => {
  const server = await show(saved), real = server.fetch
  let state = 'starting'
  globalThis.fetch = (async (path: string, init?: RequestInit) => path === '/api/setup'
    ? Response.json({ provider: 'claude-plan', model: 'claude-opus-5-6', state }) : real(path, init)) as typeof fetch
  await click(/^Choose model · GPT-6.2 Sol/)
  await click(await row('Claude Opus 5.6'))
  await until(() => chosen()?.includes('Switching models…'))
  expect((find('Message') as HTMLTextAreaElement).disabled).toBe(false)
  state = 'ready'
  await until(() => !chosen()?.includes('Switching'))
})

it('keeps a model for one chat, from the connection in use, and clears it', async () => {
  const server = await show(saved)
  await click(/^Choose model ·/)
  await click('This chat only')
  expect(names()).toEqual(['GPT-6.2 Sol', 'GPT-6 Luna'])
  await click(await row('GPT-6 Luna'))
  await until(() => server.chats()[0].model === 'gpt-6-luna')
  expect(server.chats()[0].modelProvider).toBe('openai')
  await until(() => chosen()?.includes('GPT-6 Luna · this chat'))
  await click(/^Choose model ·/)
  await click(/Use the agent.s model/)
  await until(() => !server.chats()[0].model)
  expect(server.calls.some(c => c.path === '/api/setup' && c.method === 'POST')).toBe(false)
})

it('sends what was picked for a new chat along with its first message', async () => {
  const server = await show()
  await click(/^Choose model ·/)
  await click('This chat only')
  await click(await row('GPT-6 Luna'))
  await click('Effort: Medium')
  await click(/^High/)
  await type(find('Message')!, 'Hi there')
  await press(find('Message')!, 'Enter')
  await until(() => server.calls.some(c => c.path === '/api/chat'))
  expect(server.calls.find(c => c.path === '/api/chat')!.body).toMatchObject({ model: 'gpt-6-luna', modelProvider: 'openai', effort: 'high' })
  await until(() => server.chats()[0].model === 'gpt-6-luna' && chosen()?.includes('GPT-6 Luna · this chat'))
})

it('sets how hard this chat thinks, and goes back to the agent’s own', async () => {
  const server = await show({ ...saved, models: { ...list, effort: 'high' } })
  const levels = () => [...document.querySelectorAll('[role=menuitemradio]')].map(el => el.textContent)
  await click('Effort: High')
  expect(levels()).toHaveLength(5)
  await click(/^Extra high/)
  await until(() => server.chats()[0].effort === 'xhigh')
  await click('Effort: Extra high')
  await click(/^High/)
  await until(() => !server.chats()[0].effort)
})

it('shows no pickers for local Ollama, and only a way to the settings', async () => {
  await show({ models: { provider: 'ollama', model: 'llama3.2:3b', effort: '', models: [] } })
  await until(() => find('llama3.2:3b'))
  expect(find(/^Effort/)).toBeUndefined()
  expect(find(/^Choose model/)).toBeUndefined()
})
