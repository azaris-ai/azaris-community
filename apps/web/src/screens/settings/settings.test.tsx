// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Desktop, DesktopUpdate, UpdateChannel } from '../../app/desktop'
import { openAgent } from '../../app/openChat'
import { closeOverlay } from '../../app/overlays'
import { navigate } from '../../app/router'
import { getState, renameAgent, startStore } from '../../app/store'
import { Frame } from '../../frame/Frame'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import { post } from '../../api/client'
import { sampleApps } from '../../mock/apps'
import type { MockOptions } from '../../mock/server'
import { Toaster } from '../../ui'

let server: ReturnType<typeof start>
const atlas = { id: 'default', name: 'Atlas', color: '#3868ee' }, fern = { id: 'fern', name: 'Fern', color: '#22c55e' }
const key = { configured: true, provider: 'openai', model: 'gpt-6-astra', state: 'ready' as const, fast: undefined }

async function open(path = '/app/settings/agent', options: MockOptions = {}) {
  server = start(options)
  localStorage.setItem('azaris.community.onboarding', '{"step":"done"}')
  navigate(path, { replace: true })
  await startStore('default')
  render(<><Frame/><Toaster/></>)
}
const models = { chatgpt: 'gpt-6-astra', openai: 'gpt-6-astra', anthropic: 'claude-opus-5-6' }
/** The connections an agent has saved. */
const providers = (saved: Partial<Record<keyof typeof models, boolean>>) => Object.entries(models).map(([id, model]) =>
  ({ id, name: id, model, kind: id === 'chatgpt' ? 'subscription' as const : 'api-key' as const, saved: saved[id as keyof typeof models] }))
const posts = (path: string) => server.calls.filter(c => c.path === path && c.body).map(c => c.body)
const dialog = () => document.querySelector('[role=dialog]')
const says = (text: string) => until(() => document.body.textContent?.includes(text))
afterEach(() => { unmount(); stop() })

it('restarts, stops and starts the agent and stays on its settings', async () => {
  await open()
  await until(() => find('Restart'))
  await click('Restart')
  await click('Stop')
  await says('Stopped')
  expect(find('Restart')).toBeUndefined()
  await click('Start')
  await until(() => find('Stop'))
  expect(posts('/api/agent/power').map(b => b.action)).toEqual(['restart', 'stop', 'start'])
  expect(window.location.pathname).toBe('/app/settings/agent')
})

it('cannot start an agent without an AI model, and says where to get one', async () => {
  await open(undefined, { configured: false, connected: false })
  await says('Not started yet')
  expect((await until(() => find('Start')) as HTMLButtonElement).disabled).toBe(true)
  expect(find('Connect an AI model to start it')).toBeDefined()
})

it('changes the model from the list without leaving the page', async () => {
  await open()
  await click(/^Choose model/)
  const row = await until(() => [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el => el.textContent?.includes('GPT-6 Luna')))
  await click(row)
  await says('Switched to GPT-6 Luna')
  expect(posts('/api/setup')).toEqual([expect.objectContaining({ provider: 'chatgpt', model: 'gpt-6-luna' })])
  await click('Fast mode')
  await says('Fast mode on')
  await click(/^High/)
  await says('Effort set to High')
  expect(window.location.pathname).toBe('/app/settings/agent')
})

it('shows the plan and where ChatGPT says what is left of it', async () => {
  await open()
  await says('alex@example.com')
  expect((find('Manage usage') as HTMLAnchorElement).href).toBe('https://chatgpt.com/settings/usage')
  expect(find('Show what’s left')).toBeDefined()
})

it('shows the limits of the ChatGPT plan once they can be read', async () => {
  await open(undefined, { settings: { plans: { 'chatgpt-limits': { connected: true } } } })
  await says('41% used')
  expect(find('Show what’s left')).toBeUndefined()
  expect(find('Manage usage')).toBeDefined()
})

it('switches to another ChatGPT account', async () => {
  await open()
  localStorage.setItem('azaris.community.chatgptPlanSeen', '1')
  await click('Switch account')
  await until(() => find('Continue with ChatGPT'))
  expect(posts('/api/subscriptions/chatgpt')).toEqual([{ action: 'start', again: true, other: true }])
  expect(find('Use a different account')).toBeUndefined()
  server.settings.approve('chatgpt', { account: 'sam@example.com' })
  await until(() => document.body.textContent?.includes('sam@example.com'), 8000)
  expect(dialog()).toBeNull()
})

it('goes on with a plan when the key in use is removed', async () => {
  await open(undefined, { agents: [atlas, fern], settings: { setup: { default: { ...key, providers: providers({ openai: true }) }, fern: { ...key, following: true } }, plans: { chatgpt: { connected: true } } } })
  await click('Remove the OpenAI key')
  await says('Atlas and Fern go on with your ChatGPT plan.')
  expect(find(/^Choose model/)).toBeDefined()
})

it('offers a saved connection to an agent that has none in use', async () => {
  await open(undefined, { connected: false, settings: { setup: { default: { configured: false, provider: '', model: '', state: 'unconfigured', providers: providers({ anthropic: true }) } }, plans: { chatgpt: { connected: false } } } })
  await says('Pick a model to start Atlas')
  await until(() => !(find('Choose a model') as HTMLButtonElement).disabled)
  await click('Choose a model')
  await click(await until(() => [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el => el.textContent?.includes('Claude Opus 5.6'))))
  await says('Switched to Claude Opus 5.6')
  expect(posts('/api/setup')).toEqual([expect.objectContaining({ provider: 'anthropic', model: 'claude-opus-5-6' })])
})

it('takes the others along when the main agent moves to a plan', async () => {
  await open(undefined, { agents: [atlas, fern], settings: { setup: { default: { ...key, providers: providers({ openai: true, chatgpt: true }) }, fern: { ...key, following: true, providers: providers({ openai: true }) } } } })
  await says('All your agents share these plans.')
  await click(/^Choose model/)
  await click(await until(() => [...document.querySelectorAll<HTMLElement>('[role=option]')].find(el => el.textContent?.includes('GPT-6 Luna'))))
  await says('Switched to GPT-6 Luna')
  await act(async () => openAgent('fern'))
  await act(async () => navigate('/app/settings/agent'))
  await says('Same as Atlas · Your ChatGPT plan')
  // It is the main agent's key, so there is nothing of Fern's to remove.
  expect(find('Remove the OpenAI key')).toBeUndefined()
  expect(document.body.textContent).toContain('Your own keys')
})

it('signs out of a plan for every agent', async () => {
  await open(undefined, { agents: [atlas, fern], settings: { plans: { supergrok: { connected: true } } } })
  await click('Disconnect')
  await says('ChatGPT disconnected for all agents')
  await says('Atlas goes on with your SuperGrok plan.')
  expect(posts('/api/subscriptions/chatgpt')).toEqual([{ action: 'disconnect' }])
  expect(posts('/api/setup')).toEqual([])
  await act(async () => openAgent('fern'))
  await act(async () => navigate('/app/settings/agent'))
  await says('Your SuperGrok plan')
})

it('asks for a new sign-in when the old one ran out', async () => {
  await open(undefined, { settings: { plans: { chatgpt: { expired: true } } } })
  await says('GPT models pause until you reconnect.')
  await until(() => document.querySelector('nav')?.ownerDocument.body.textContent?.includes('Sign-in expired'))
  expect(find('Reconnect ChatGPT')).toBeDefined()
})

it('signs in to ChatGPT, says once whose plan it is, and uses it', async () => {
  await open(undefined, { settings: { setup: { default: key }, plans: { chatgpt: { connected: false, state: 'idle', account: undefined } } } })
  await click('Connect ChatGPT')
  const link = await until(() => find('Continue with ChatGPT')) as HTMLAnchorElement
  expect([link.href, link.target]).toEqual(['https://example.com/authorize', '_blank'])
  server.settings.approve('chatgpt')
  await until(() => find('Got it'), 8000)
  expect(dialog()!.textContent).toContain('You’re using your ChatGPT plan'.replace('’', "'"))
  expect(posts('/api/setup')).toEqual([])
  await click('Got it')
  await until(() => posts('/api/setup').some(b => b.provider === 'chatgpt'))
  await until(() => !dialog())
  expect(posts('/api/subscriptions/chatgpt')).toEqual([{ action: 'start' }])
})

it('finishes a ChatGPT sign-in from a browser on another computer', async () => {
  await open(undefined, { settings: { setup: { default: key }, plans: { chatgpt: { connected: false, state: 'idle', account: undefined } } } })
  localStorage.setItem('azaris.community.chatgptPlanSeen', '1')
  await click('Connect ChatGPT')
  await click(await until(() => find('Is your browser on another computer?')))
  const field = dialog()!.querySelector('input')!
  await type(field, 'http://127.0.0.1:3210/auth/callback?code=c&state=s')
  await click('Finish')
  await until(() => posts('/api/setup').some(b => b.provider === 'chatgpt'))
  expect(posts('/api/subscriptions/chatgpt').at(-1)).toEqual({ action: 'finish', address: 'http://127.0.0.1:3210/auth/callback?code=c&state=s' })
})

it('leaves a sign-in that is closed', async () => {
  await open(undefined, { settings: { setup: { default: key }, plans: { chatgpt: { connected: false, state: 'idle', account: 'alex@example.com' } } } })
  await click('Connect ChatGPT')
  await click(await until(() => find('Use a different account')))
  await until(() => posts('/api/subscriptions/chatgpt').some(b => b.other))
  await click('Cancel')
  await until(() => posts('/api/subscriptions/chatgpt').at(-1).action === 'cancel')
  expect(posts('/api/setup')).toEqual([])
})

it('says why a key does not work and keeps the box open', async () => {
  await open()
  await click('Add a key')
  await click('Claude key')
  await type(await until(() => dialog()?.querySelector<HTMLElement>('input[type=password]')), 'sk-ant-bad')
  await click('Connect')
  await says('This key was turned down.')
  await type(dialog()!.querySelector<HTMLElement>('input[type=password]')!, 'sk-ant-good')
  await click('Connect')
  await says('Claude key on file')
  await click('Remove the Claude key')
  await until(() => !find('Remove the Claude key'))
})

it('asks which model an endpoint of your own should use', async () => {
  const custom = { id: 'custom', name: 'OpenAI-compatible', model: '', kind: 'api-key' as const, baseUrl: 'https://models.example.com/v1' }
  await open(undefined, { settings: { setup: { default: { ...key, providers: [custom] } } } })
  await click('Add a key')
  await click(find(/Your endpoint|custom/i)!)
  await says('Goes to https://models.example.com/v1')
  await type(dialog()!.querySelector<HTMLElement>('input[type=password]')!, 'example-key')
  expect((find('Connect') as HTMLButtonElement).disabled).toBe(true)
  await type(dialog()!.querySelector<HTMLElement>('input[id$=-model]')!, 'my-model')
  await click('Connect')
  await until(() => posts('/api/setup').length)
  expect(posts('/api/setup')[0]).toMatchObject({ provider: 'custom', model: 'my-model', apiKey: 'example-key' })
})

it('gives every agent this connection, and lets one follow the main agent again', async () => {
  await open(undefined, { agents: [atlas, fern], settings: { setup: { default: key, fern: { ...key, provider: 'openrouter', model: 'anthropic/claude-opus-5.6' } } } })
  await click('Use for all 2 agents')
  await says('Applied to all 2 agents')
  unmount()
  await open('/app/settings/agent', { agents: [atlas, fern], settings: { setup: { default: key, fern: { ...key, provider: 'openrouter' } } } })
  await act(async () => openAgent('fern'))
  await act(async () => navigate('/app/settings/agent'))
  await click('Use main agent settings')
  await says('Same as Atlas')
  expect(posts('/api/setup/shared')).toEqual([{ action: 'follow' }])
})

it('saves the name, badge and look in place', async () => {
  await open('/app/settings/agent#profile', { agents: [atlas, { ...fern, job: 'Looks things up' }] })
  await act(async () => openAgent('fern'))
  await act(async () => navigate('/app/settings/agent#profile'))
  const [name, badge] = await until(() => { const all = [...page.querySelectorAll<HTMLInputElement>('form input:not([type=file])')]; return all.length === 2 ? all : undefined })
  await type(name, 'atlas')
  await says('You already have an agent called atlas.')
  await type(name, 'Maple')
  await type(badge, 'Research')
  await click(/Letter$/)
  await click('Save')
  await says('Maple updated')
  expect(getState().agents[1]).toMatchObject({ name: 'Maple', label: 'Research', letter: true })
  await says('Looks things up')
  await click('Clear')
  await click('Clear')
  await says("Tell Maple what you'd like it to do")
  expect(window.location.pathname).toBe('/app/settings/agent')
})

it('takes over a rename from elsewhere and keeps what is being edited', async () => {
  await open('/app/settings/agent#profile', { agents: [atlas, fern] })
  await act(async () => openAgent('fern'))
  await act(async () => navigate('/app/settings/agent#profile'))
  const [name, badge] = await until(() => { const all = [...page.querySelectorAll<HTMLInputElement>('form input:not([type=file])')]; return all.length === 2 ? all : undefined })
  await type(badge, 'Research')
  await act(async () => renameAgent(getState().agents[1], 'Aspen'))
  await until(() => name.value === 'Aspen')
  expect(badge.value).toBe('Research')
  await click('Save')
  await says('Aspen updated')
  expect(getState().agents[1]).toMatchObject({ name: 'Aspen', label: 'Research' })
})

it('switches an app off for one agent', async () => {
  await open('/app/settings/agent#apps', { agents: [atlas, fern], apps: sampleApps })
  await click('GitHub (Work) for Atlas')
  await says('Switched off for Atlas.')
  expect(posts('/api/agent/apps')).toEqual([{ id: 'github', on: false }])
})

it('shows an app that was just connected, by the name the owner gave it', async () => {
  await open('/app/settings/agent#apps', { agents: [atlas, fern] })
  await says('No apps connected yet')
  await click('Connect an app')
  await act(async () => closeOverlay())
  await act(async () => { await post('/api/apps', { action: 'connect', app: 'custom_mcp', label: 'Family notes', values: { url: 'https://notes.example.com/mcp' } }) })
  await says('Family notes')
  await says('1 of 1 on')
})

it('frees space, and asks before it deletes a file', async () => {
  await open('/app/settings/agent#storage')
  await says('19 GB of 60 GB used')
  await click('Clear caches')
  await says('Cleared caches: freed 620 MB.')
  await click('Delete workspace/dataset')
  expect(posts('/api/agent/storage')).toHaveLength(1)
  await says('Everything inside it goes too.')
  await click('Delete')
  await says('Deleted workspace/dataset: freed 730 MB.')
})

it('reports the browser’s zone, and keeps the one the owner chose', async () => {
  await open('/app/settings')
  await until(() => posts('/api/owner').length)
  expect(posts('/api/owner')).toEqual([{ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, captured: true }])
  unmount()
  await open('/app/settings', { settings: { owner: { timeZone: 'Asia/Tokyo', zoneChosen: true } } })
  await says('Asia/Tokyo')
  const field = await until(() => find('Time zone') && document.querySelector<HTMLInputElement>('[role=combobox]'))
  await act(async () => field.focus())
  await type(field, 'stock')
  const row = await until(() => [...document.querySelectorAll('[role=option]')].find(el => el.textContent?.includes('Stockholm')))
  await act(async () => { row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })) })
  await click('Save time zone')
  await says('Your agent switches to Stockholm time now.')
  expect(posts('/api/owner')).toEqual([{ timeZone: 'Europe/Stockholm' }])
})

it('saves what the agents call their owner', async () => {
  await open('/app/settings#account')
  const field = await until(() => { const el = page.querySelector<HTMLInputElement>('form input'); return el && !el.disabled ? el : undefined })
  await type(field, ' Sam ')
  await click('Save')
  await says('Your agents call you Sam')
  await until(() => [...page.querySelectorAll('h1')].some(h => h.textContent!.startsWith('Sam')))
  expect(posts('/api/owner').at(-1)).toEqual({ name: 'Sam' })
})

const pick = (label: string, value: string) => act(async () => {
  const field = [...document.querySelectorAll('select')].find(el => el.getAttribute('aria-label') === label || [...el.labels].some(l => l.textContent === label))!
  field.value = value
  field.dispatchEvent(new Event('change', { bubbles: true }))
})

it('sets how an agent talks, and keeps it with the agent', async () => {
  await open('/app/settings/agent#voice', { voice: {} })
  await says('Words to listen for')
  const voice = () => document.querySelector<HTMLSelectElement>('select[aria-label="Speech voice"]')!
  expect([...voice().options].map(o => o.textContent)).toEqual(['Default', 'Heart', 'Michael', 'Emma (British)'])
  await pick('Speak language', 'fr')
  expect([...voice().options].map(o => o.textContent)).toEqual(['Default', 'Siwis'])
  expect([...document.querySelectorAll('option')].find(o => o.value === 'de')).toMatchObject({ disabled: true, textContent: 'Deutsch · German (needs your own voice)' })
  await pick('Voice replies', 'full')
  await pick('While it works', 'off')
  await pick('Thinking in Speak', 'high')
  await type(document.querySelector('textarea[aria-label="Words to listen for"]')!, 'Acme Corp\n\nLucius')
  await click('Save', document.querySelector('#agent-panel-voice')!)
  await says('Saved.')
  expect(posts('/api/voice').at(-1)).toEqual({ action: 'choose', agent: 'default', prefs: { language: 'fr', voice: '', replies: 'full', progress: 'off', thinking: 'high', words: ['Acme Corp', 'Lucius'] } })
  await click('Add your own voices')
  await says('No custom voices yet.')
})

it('adds a voice of your own, and asks before it takes it away', async () => {
  await open('/app/settings#voices', { voice: {} })
  await click('Add custom voice')
  const fields = [...document.querySelectorAll<HTMLInputElement>('#account-panel-voices form input')]
  await type(fields[0], 'Alex')
  await type(fields[1], 'abc123')
  await type(fields[2], 'wrong')
  await act(async () => fields[0].form!.requestSubmit())
  await says('didn’t accept this API key')
  await type(fields[2], 'right')
  await act(async () => fields[0].form!.requestSubmit())
  await says('Alex and its API key are saved.')
  await click('Edit')
  expect(document.querySelector<HTMLInputElement>('#account-panel-voices input[type=password]')!.value).toBe('')
  await click('Cancel')
  await click('Remove', document.querySelector('#account-panel-voices')!)
  await says('resets any agents using it')
  await click('Remove voice')
  await says('Voice removed.')
})

it('has the voice preferences only where there is voice', async () => {
  await open('/app/settings#preferences', { voice: {} })
  await says('Tidy up dictation')
  expect(document.querySelector('[role=switch][aria-label="Thinking sound"]')!.getAttribute('aria-checked')).toBe('true')
  await pick('Wait before replying', '3000')
  expect(localStorage.getItem('azaris.community.speak-wait')).toBe('3000')
  unmount()
  await open('/app/settings#preferences')
  await says('Sidebar layout')
  expect(document.body.textContent).not.toMatch(/Tidy up dictation|ElevenLabs/)
})

it('tells an owner who set up earlier about the count once, and keeps its switch in Account', async () => {
  await open('/app', { count: { shown: false } })
  await says('one anonymous message a day')
  expect(posts('/api/count')).toEqual([])
  await click('What it sends')
  await says('Count this workspace')
  expect(posts('/api/count')).toEqual([{ shown: true }])
  await click('Count this workspace')
  await until(() => posts('/api/count').length === 2)
  expect(posts('/api/count').at(-1)).toEqual({ on: false, shown: true })
  await until(() => find('Count this workspace')?.getAttribute('aria-checked') === 'false')
})

it('names the version an update brings, and restarts into it', async () => {
  const listeners = new Set<(update: DesktopUpdate) => void>()
  const tell = (update: DesktopUpdate) => act(() => listeners.forEach(listener => listener(update)))
  const install = vi.fn(async () => true)
  window.azarisDesktop = {
    updates: { get: async () => ({ kind: 'none' }), onChange: callback => { listeners.add(callback); return () => { listeners.delete(callback) } }, install,
      channel: async () => ({ version: '0.9.0-nightly.41', nightly: true }), onChannel: () => () => {} },
    notifications: { show: async () => true, onClick: () => () => {}, setBadge: async () => {} },
  } satisfies Desktop
  try {
    await open('/app/settings#updates')
    await says('Azaris 0.9.0-nightly.41')
    expect(document.body.textContent).not.toContain('Restart to update')
    tell({ kind: 'downloading', version: '0.9.0-nightly.42', percent: 40 })
    await says('Downloading Azaris 0.9.0-nightly.42')
    await says('40% done')
    tell({ kind: 'ready', version: '0.9.0-nightly.42' })
    await says('Azaris 0.9.0-nightly.42 is ready')
    await click('Restart to update')
    expect(install).toHaveBeenCalledOnce()
  } finally { delete window.azarisDesktop }
})

it('switches between regular and nightly updates in the app, and has no such section in a browser', async () => {
  const listeners = new Set<(channel: UpdateChannel | null) => void>()
  const setNightly = vi.fn(async (nightly: boolean) => { const now = { version: '0.8.2', nightly }; listeners.forEach(tell => tell(now)); return now })
  window.azarisDesktop = {
    updates: { get: async () => ({ kind: 'none' }), onChange: () => () => {}, install: async () => true,
      channel: async () => ({ version: '0.8.2', nightly: false }), onChannel: callback => { listeners.add(callback); return () => { listeners.delete(callback) } }, setNightly },
    notifications: { show: async () => true, onClick: () => () => {}, setBadge: async () => {} },
  } satisfies Desktop
  try {
    await open('/app/settings#updates')
    await says('This app gets regular updates.')
    await click('Nightly updates')
    expect(setNightly).toHaveBeenCalledWith(true)
    await says('This app gets nightly updates.')
    expect(page.querySelector('.fr-nightly')).not.toBeNull()
    await click('Nightly updates')
    expect(setNightly).toHaveBeenLastCalledWith(false)
    await says('This app gets regular updates.')
  } finally { delete window.azarisDesktop }
  unmount()
  stop()
  await open('/app/settings')
  await says('Time zone')
  expect(document.body.textContent).not.toContain('App updates')
})
