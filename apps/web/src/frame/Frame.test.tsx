// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAccountForTests } from '../app/account'
import type { CloudOffer } from '../app/desktop'
import { saveOwner } from '../app/owner'
import { setSidebarLayout } from '../app/preferences'
import { getRoute, navigate } from '../app/router'
import { getState, readStatus, resetStoreForTests, startStore } from '../app/store'
import { syncPrefs } from '../app/workspacePrefs'
import { sampleData, uuid, type MockOptions } from '../mock/server'
import { click, find, page, press, render, rightClick, setWidth, start, stop, type, unmount, until } from '../mock/testing'
import { Toaster } from '../ui'
import { Frame } from './Frame'

let server: ReturnType<typeof start>
async function show(path = '/app/chat/default', options: MockOptions = {}, width: 'wide' | 'phone' = 'wide') {
  server = start({ mode: 'external', ...sampleData(), ...options })
  setWidth(width)
  window.history.replaceState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  await startStore(getRoute().agent)
  await syncPrefs()
  render(<><Frame/><Toaster/></>)
  await until(() => getState().chats.default && page.querySelector('.fr-workspace, .fr-notice'))
}
const row = (name: string) => [...page.querySelectorAll('[data-agent-id]')].find(el => el.textContent!.replace(/^.?(?=[A-Z][a-z])/, '').startsWith(name))!
const chats = () => page.querySelectorAll<HTMLElement>('[aria-label="Conversations"] button, .fr-phone button')
const chat = (title: string) => [...chats()].find(el => el.textContent!.startsWith(title))!
const menu = () => [...document.querySelectorAll('[role=menu] [role=menuitem]')].map(el => el.textContent)
const field = (name: string) => until(() => find(name))
const bar = () => page.querySelector<HTMLElement>('[aria-label="Agent pages"]')!
const tab = (name: string) => [...bar().querySelectorAll('a')].find(a => a.textContent!.startsWith(name))!
const tabs = () => [...bar().querySelectorAll('a')].map(a => a.textContent)

afterEach(() => { unmount(); stop() })

it('opens the newest chat and names it in the address', async () => {
  await show('/')
  await until(() => page.querySelector('[data-transcript] strong'))
  expect(getRoute()).toMatchObject({ page: 'chat', agent: 'default', session: server.chats()[0].id })
  await click(chat('Draft'))
  await until(() => page.textContent!.includes('We need two volunteers'))
  await click(row('Fern').querySelector('button')!)
  await until(() => page.textContent!.includes('Early morning'))
  expect(getRoute().agent).toBe('fern')
})

it('opens the card an agent’s link names, on any screen', async () => {
  for (const width of ['wide', 'phone'] as const) {
    await show('/app/integrations?open=notion', {}, width)
    await until(() => document.querySelectorAll('[role=dialog]')[1]?.textContent!.includes('Notion'))
    expect(window.location.pathname).not.toContain('integrations')
    unmount(); stop()
  }
})

it('says why commands and files are off, on every page, until they are back', async () => {
  let off = 'Your agent’s computer isn’t running.'
  await show('/app/chat/default', { mode: 'managed', computer: () => off })
  await until(() => page.querySelector('.fr-computer')?.textContent === off)
  await click(tabs().includes('Files') ? 'Files' : 'Terminal')
  expect(page.querySelector('.fr-computer')).not.toBeNull()
  await click('Dismiss')
  expect(page.querySelector('.fr-computer')).toBeNull()
  off = ''
  await act(() => readStatus())
  off = 'It is off again.'
  await act(() => readStatus())
  expect(page.querySelector('.fr-computer')!.textContent).toBe(off)
})

it('renames, pins, archives and deletes a chat from its row menu', async () => {
  await show()
  await rightClick(chat('Draft'))
  expect(menu()).toEqual(['Rename', 'Pin', 'Archive', 'Delete'])
  await click('Rename')
  const input = await field('Conversation name')
  await type(input, 'Volunteers')
  await press(input, 'Enter')
  await until(() => server.chats()[1].title === 'Volunteers')
  await rightClick(chat('Volunteers'))
  await click('Pin')
  expect(chats()[0].textContent).toMatch(/^Volunteers/)
  await rightClick(chat('Volunteers'))
  await click('Archive')
  expect(chat('Volunteers')).toBeUndefined()
  await click(/^Archived/)
  await rightClick(chat('Volunteers'))
  expect(menu()).toEqual(['Unarchive', 'Delete'])
  await click('Delete')
  await until(() => server.chats().length === 1)
})

it('starts a new chat that only becomes one with its first message', async () => {
  await show()
  await click('New chat')
  await until(() => page.querySelector('[aria-label="Conversations"] > [aria-current]')?.textContent === 'New chat')
  expect(server.chats()).toHaveLength(2)
  const box = await field('Message')
  await type(box, 'Plan the week')
  await press(box, 'Enter')
  await until(() => chat('Plan the week'))
  await until(() => server.chats().length === 3)
  expect(page.querySelector('[aria-label="Conversations"] > [aria-current]')).toBeNull()
})

it('comes back to the chat that was open, also a new one with something typed', async () => {
  await show()
  await click(chat('Draft'))
  const { session } = getRoute()
  await click('Documents', bar())
  await click('Chat', bar())
  expect(getRoute().session).toBe(session)
  await click('New chat')
  await type(await field('Message'), 'Half a thought')
  const { session: blank } = getRoute()
  await click('Files', bar())
  await click('Chat', bar())
  expect(getRoute().session).toBe(blank)
  expect(await field('Message')).toMatchObject({ value: 'Half a thought' })
})

it('puts the cursor in the box a menu opens to name something', async () => {
  // Browsers ignore focus on what they do not draw. jsdom does not.
  const focus = HTMLElement.prototype.focus
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (this: HTMLElement) {
    if (getComputedStyle(this).visibility !== 'hidden') focus.call(this)
  })
  await show()
  await click('Atlas options')
  await click('Rename')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Rename Atlas')
  await press(document.activeElement!, 'Escape')
  // A face is drawn anew inside its new section. The box stays.
  await act(async () => { setSidebarLayout('rail') })
  await rightClick(find(/^Atlas/, page.querySelector('nav[aria-label=Agents]')!)!)
  await click('Move to new section')
  const input = await field('Name the new section')
  expect(document.activeElement).toBe(input)
  await type(input, 'Clients')
  await press(input, 'Enter')
  expect(find('Clients', page.querySelector('nav[aria-label=Agents]')!)).toBeTruthy()
})

it('offers to try again when the chats can’t be read', async () => {
  const real = vi.fn(async () => new Response('', { status: 500 }))
  await show()
  const fetch = server.fetch
  unmount()
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => path === '/api/chats' ? real() : fetch(path, init))
  resetStoreForTests()
  window.history.replaceState(null, '', '/app/chat/default')
  window.dispatchEvent(new PopStateEvent('popstate'))
  await startStore('default')
  render(<Frame/>)
  await until(() => chat('Couldn’t load the conversations') && page.querySelector('.az-retry'))
  expect(page.textContent).not.toContain('Say hello')
  vi.stubGlobal('fetch', fetch)
  await click(page.querySelector<HTMLElement>('.az-retry')!)
  await until(() => chat('Summarize'))
})

it('has the agent menu, with a rename in place and the delete that asks for the name', async () => {
  await show('/app/chat/default', { mode: 'managed' })
  await rightClick(row('Atlas'))
  expect(menu()).toEqual(['Rename', 'Restart', 'Move to new section', 'Agent settings'])
  await press(document.body, 'Escape')
  await rightClick(row('Fern'))
  await click('Rename')
  const input = await field('Agent name')
  await type(input, 'Moss')
  await press(input, 'Enter')
  await until(() => server.agents()[1].name === 'Moss')
  await rightClick(row('Moss'))
  await click('Delete agent…')
  expect(find('Delete agent')).toMatchObject({ disabled: true })
  await type(document.querySelector<HTMLElement>('.fr-delete input')!, 'moss')
  await click('Delete agent')
  await until(() => server.agents().length === 1)
  expect(row('Moss')).toBeUndefined()
})

it('puts agents in sections and creates agents', async () => {
  await show()
  await click('New agent or section')
  await click(/^New section/)
  const input = await field('Section name')
  await type(input, 'Clients')
  await press(input, 'Enter')
  expect(page.textContent).toContain('Drag agents here')
  await rightClick(row('Fern'))
  await click('Move to')
  await click('Clients', document.querySelector('[aria-label="Move to"]')!)
  await until(() => Object.keys((server.preferences() as any).assignments ?? {}).join() === 'fern')
  await click('Clients', page.querySelector('aside')!)
  expect(row('Fern')).toBeUndefined()
  await click('New agent or section')
  await click(/^New agent/, document.querySelector('[role=menu]')!)
  await type(await field('Agent name'), 'fern')
  expect(document.body.textContent).toContain('You already have an agent called fern.')
  await type(await field('Agent name'), 'Moss')
  await click('Create Moss')
  await until(() => getState().agents.length === 3 && getState().active === getState().agents[2].id)
  expect(page.textContent).toContain('Moss created')
})

it('shows working, waiting and unread for every agent', async () => {
  await show('/app/chat/default', { reply: () => ({ text: 'Done.', ask: { label: 'Run a command' } }) })
  const id = server.chats('fern')[0].id!
  await until(() => server.calls.some(c => c.path === '/api/events'))
  await server.fetch('/api/chat', { method: 'POST', headers: { 'X-Azaris-Agent': 'fern' }, body: JSON.stringify({ sessionId: id, turnId: uuid(1), message: 'Go' }) })
  await until(() => row('Fern').textContent!.includes('Needs you'))
  const step = getState().chats.fern!.find(c => c.id === id)
  expect(step?.needsYou).toBe(true)
  server.emit({ type: 'chat', agent: 'fern', ...step!, needsYou: false, running: false, unread: true })
  await until(() => row('Fern').querySelector('[aria-label="1 unread"]'))
  await until(() => document.title.startsWith('(1) '))
})

it('searches this agent’s messages and names matches in other agents', async () => {
  await show()
  await type(find(/^Search chats and messages/)!, 'water')
  await until(() => page.textContent!.includes('In other agents'))
  expect(page.querySelector('[aria-label="Matches in other agents"]')!.textContent).toContain('Fern')
  await click(page.querySelector<HTMLElement>('[aria-label="Matches in other agents"] button')!)
  await until(() => getRoute().agent === 'fern')
})

it('moves pages between the bar and More, and keeps them there', async () => {
  await show()
  expect(tabs()).toEqual(['Chat', 'Review', 'Documents', 'Routine', 'Memories', 'Files'])
  await rightClick(tab('Memories'))
  await click('Remove from top bar')
  expect(tabs()).not.toContain('Memories')
  await click(/^More pages/)
  await until(() => menu().length)
  expect(menu()).toEqual(['Memories', 'Activity', 'Terminal', 'Logs'])
  await click('Terminal')
  await until(() => getRoute().page === 'terminal')
  await until(() => (server.preferences() as any).topBar?.memories === false)
})

it('has Speak in More where there is voice, on the whole window', async () => {
  await show(undefined, { mode: 'managed', voice: {} })
  await click(/^More pages/)
  await until(() => menu().includes('Speak'))
  await click('Speak')
  await until(() => page.querySelector('[aria-label=Speak]'))
  expect(getRoute()).toMatchObject({ page: 'speak', agent: 'default' })
  expect(page.querySelector<HTMLElement>('.fr-workspace')!.hidden).toBe(true)
  expect(page.querySelectorAll('.az-conversation')).toHaveLength(1)
  const { session } = getRoute()
  await click('Back to Chat')
  await until(() => !page.querySelector('.fr-speak'))
  expect(getRoute()).toMatchObject({ page: 'chat', session })
})

it('counts the drafts that wait on Review, and marks More once it is moved there', async () => {
  await show()
  server.emit({ type: 'review', agent: 'default', waiting: 1 })
  await until(() => tab('Review').textContent === 'Review1')
  await rightClick(tab('Review'))
  await click('Remove from top bar')
  expect(tabs()).toEqual(['Chat', 'Documents', 'Routine', 'Memories', 'Files'])
  expect(find(/^More pages/)!.getAttribute('aria-label')).toMatch(/review/i)
})

it('draws the layout picked under Settings → Preferences', async () => {
  await show('/app/settings')
  const pick = async (name: string) => {
    await click(/^Preferences/)
    const select = await until(() => document.querySelector<HTMLSelectElement>('#sidebar-layout'))
    await act(async () => {
      select.value = [...select.options].find(o => o.text === name)!.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const lists = () => page.querySelectorAll('[aria-label="Conversations"]').length
  expect(page.querySelectorAll('aside')).toHaveLength(2)
  expect(tabs()).not.toContain('Updates')
  await pick('List')
  await until(() => tabs().includes('Updates'))
  await click(row('Fern').querySelector('button')!)
  await until(() => lists() === 2)
  await act(async () => navigate('/app/settings'))
  await pick('Agent faces')
  await until(() => page.querySelector('nav[aria-label=Agents]'))
  expect(lists()).toBe(1)
})

it('covers the frame with an account page and comes back to the chat', async () => {
  await show()
  await click('Account')
  await click('Settings')
  await until(() => page.querySelector('.fr-account-page'))
  expect(page.querySelector<HTMLElement>('.fr-workspace')!.hidden).toBe(true)
  await click('Back to Atlas')
  await until(() => !page.querySelector('.fr-account-page'))
  expect(getRoute().page).toBe('chat')
})

it('writes feedback from the account menu', async () => {
  await show()
  await click('Account')
  expect(menu()).toEqual(['Settings', 'Usage', 'Send feedback'])
  await click('Send feedback')
  await until(() => page.querySelector('[role=dialog] textarea'))
  expect(page.querySelector('[role=dialog]')!.textContent).toContain('Review on GitHub')
  await press(document.body, 'Escape')
  await until(() => !page.querySelector('[role=dialog]'))
})

it('climbs from the agents to a chat on a phone, and back again', async () => {
  await show('/', {}, 'phone')
  await until(() => getRoute().phone === 'home')
  expect(page.textContent).toContain('Early morning, every second day.')
  await click(row('Atlas').querySelector('button')!)
  expect(page.textContent).toContain('2 conversations')
  await click(chat('Draft'))
  await until(() => page.textContent!.includes('We need two volunteers'))
  await click('Draft the volunteer email, conversation options')
  expect(menu()).toEqual(['Rename', 'Pin', 'Agent settings', 'Archive', 'Delete'])
  await press(document.body, 'Escape')
  await click('Back to conversations')
  await until(() => getRoute().phone === 'agent')
  await click('Back to agents')
  await until(() => getRoute().phone === 'home')
})

it('opens a phone page from the chips and lists the rest under More', async () => {
  await show('/app/chat/default', {}, 'phone')
  await click(row('Atlas').querySelector('button')!)
  await click('More pages')
  await until(() => find('Add Activity to top bar'))
  expect([...document.querySelectorAll('[aria-label^="Add "]')].map(el => el.getAttribute('aria-label')!.split(' ')[1])).toEqual(['Activity', 'Terminal', 'Logs'])
  await click('Add Activity to top bar')
  await press(document.body, 'Escape')
  await click('Activity')
  await until(() => getRoute().page === 'activity' && getRoute().phone === 'workspace')
  expect(page.querySelector('.fr-bar')!.textContent).toContain('Atlas')
})

it('opens a connector link once and cleans the address', async () => {
  await show('/app/chat/default?plugins=1')
  await until(() => document.querySelector('[role=dialog], dialog'))
  expect(window.location.search).not.toContain('plugins')
})

it('offers a retry instead of a blank page when nothing answers', async () => {
  server = start({ mode: 'external' })
  vi.stubGlobal('fetch', async () => { throw TypeError('offline') })
  await startStore()
  render(<Frame/>)
  expect(page.textContent).toContain('We couldn’t load your agents')
  vi.stubGlobal('fetch', server.fetch)
  await click('Try again')
  await until(() => page.querySelector('.fr-workspace'))
})

it('lets a new agent say hi first, once', async () => {
  await show('/app/chat/default', { mode: 'managed' })
  await click('New agent or section')
  await click(/^New agent/, document.querySelector('[role=menu]')!)
  await type(await field('Agent name'), 'Moss')
  await click('Create Moss')
  await until(() => page.textContent!.includes('I’m Moss. What would you like me to work on?'))
  const moss = getState().agents.find(a => a.name === 'Moss')!
  expect(server.chats(moss.id)).toHaveLength(1)
  expect(getRoute()).toMatchObject({ agent: moss.id, session: server.chats(moss.id)[0].id })
  expect(server.chats(moss.id)[0].messages.map(m => m.role)).toEqual(['assistant'])
  expect(page.querySelector('.az-you, .cv-you')).toBeNull()
  await click(row('Atlas').querySelector('button')!)
  await click(row('Moss').querySelector('button')!)
  await until(() => !getState().agents.find(a => a.name === 'Moss')!.new)
  expect(server.calls.filter(c => c.path === '/api/chats/welcome')).toHaveLength(1)
})

it('says when there is hardly any memory for another agent, and still makes it', async () => {
  await show('/app/chat/default', { mode: 'managed', crowded: true })
  await click('New agent or section')
  await click(/^New agent/, document.querySelector('[role=menu]')!)
  await until(() => document.body.textContent!.includes('Docker is almost out of memory'))
  await type(await field('Agent name'), 'Moss')
  await click('Create Moss')
  await until(() => getState().agents.some(a => a.name === 'Moss'))
})

it('asks for the greeting again on the next visit when it failed', async () => {
  await show('/app/chat/default', { mode: 'managed' })
  const asked = vi.fn(async () => Response.json({ started: true }))
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => path === '/api/chats/welcome' ? asked() : server.fetch(path, init))
  await click('New agent or section')
  await click(/^New agent/, document.querySelector('[role=menu]')!)
  await type(await field('Agent name'), 'Moss')
  await click('Create Moss')
  await until(() => asked.mock.calls.length)
  // The reply ended with an error: still new, and nothing said.
  act(() => navigate('/app/settings'))
  await until(() => getRoute().page === 'settings')
  expect(asked).toHaveBeenCalledTimes(1)
  await click(row('Moss').querySelector('button')!)
  await until(() => asked.mock.calls.length === 2)
})

it('tells the agents which time zone this browser is in', async () => {
  await show('/app/chat/default', { mode: 'managed' })
  await until(() => server.calls.some(c => c.path === '/api/owner' && c.body?.captured))
  expect(server.calls.find(c => c.path === '/api/owner' && c.body)!.body).toEqual({ timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, captured: true })
  await act(() => saveOwner({ name: 'Sam' }))
  expect(page.querySelector('.fr-account')!.textContent).toBe('SSam')
})

it('says why an agent with no AI model does not start', async () => {
  await show('/app/files', { mode: 'managed', configured: false, agents: [{ id: 'default', name: 'Atlas', color: '#3868ee', status: 'idle' }] })
  await click('Start')
  await until(() => page.querySelector('.ui-toasts')!.textContent!.includes('Couldn’t start AtlasConnect a model provider before starting this agent.'))
  expect(page.querySelector('.fr-bar')!.textContent).toContain('Idle')
})

const workspaces = () => page.querySelector('[aria-label^="Switch workspace"]')

it.each(['wide', 'rail', 'phone'] as const)('has the menu of servers above Integrations in the desktop app (%s)', async width => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh Electron/44')
  const popup = vi.spyOn(window, 'open').mockReturnValue(null)
  await show('/', { mode: 'managed' }, width === 'phone' ? 'phone' : 'wide')
  if (width === 'rail') await act(async () => setSidebarLayout('rail'))
  const servers = () => [...document.querySelectorAll<HTMLElement>('[role=menu][aria-label=Servers] [role=menuitemradio]')]
  const button = await until(() => page.querySelector('[aria-label="Server: This Mac"]'))
  expect(button.nextElementSibling!.textContent || button.nextElementSibling!.getAttribute('aria-label')).toBe('Integrations')
  expect(workspaces()).toBeNull()
  await click('Server: This Mac')
  expect(servers().map(s => [s.querySelector('.block')!.textContent, s.getAttribute('aria-checked')]))
    .toEqual([['This Mac', 'true'], ['Azaris Cloud', 'false']])
  // The one already open only closes the menu.
  await click(servers()[0])
  expect(servers()).toEqual([])
  expect(popup).not.toHaveBeenCalled()
  await click('Server: This Mac')
  await click(servers()[1])
  expect(popup).toHaveBeenCalledExactlyOnceWith('/__azaris/cloud/app', '_blank', 'noopener,noreferrer')
  expect(servers()).toEqual([])
  await click('Account')
  expect(menu()).toEqual(['Settings', 'Usage', 'Send feedback'])
  vi.restoreAllMocks()
})

describe('Azaris Cloud from the menu of servers', () => {
  const offer = { price: '$97', period: 'month', trialDays: 3 } as const
  async function pick(cloud: { known?: boolean; offer?: CloudOffer | null; email?: string }) {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 12) })
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Macintosh Electron/44')
    const popup = vi.spyOn(window, 'open').mockReturnValue(null)
    const open = vi.fn(async () => {})
    window.azarisDesktop = {
      updates: { get: async () => ({ kind: 'none' }), onChange: () => () => {}, install: async () => true },
      notifications: { show: async () => true, onClick: () => () => {}, setBadge: async () => {} },
      cloud: { known: async () => cloud.known ?? false, offer: async () => cloud.offer === undefined ? offer : cloud.offer, open },
    }
    await show('/', { mode: 'managed', account: { email: cloud.email } })
    await until(() => page.querySelector('[aria-label="Server: This Mac"]'))
    await click('Server: This Mac')
    await click([...document.querySelectorAll<HTMLElement>('[role=menuitemradio]')][1])
    return { popup, open }
  }
  const screen = () => until(() => document.querySelector<HTMLElement>('[aria-labelledby=cloud-title]'))
  const button = (label: string) => until(() => [...document.querySelectorAll<HTMLButtonElement>('[aria-labelledby=cloud-title] button')].find(b => b.textContent === label && !b.disabled))
  afterEach(() => { delete window.azarisDesktop; resetAccountForTests(); vi.useRealTimers(); vi.restoreAllMocks() })

  it('says what it costs today and starts the trial', async () => {
    const { popup, open } = await pick({})
    const start = await button('Start 3-day free trial')
    const text = (await screen()).textContent
    for (const said of ['$97a month', 'Jan 2We email you a reminder', 'Jan 3Your plan starts', 'stay free']) expect(text).toContain(said)
    await click(start)
    expect(open).toHaveBeenCalledExactlyOnceWith('signup')
    expect(popup).not.toHaveBeenCalled()
    expect(document.querySelector('[aria-labelledby=cloud-title]')).toBeNull()
  })

  it('signs in an owner who has an account already', async () => {
    const { open } = await pick({ email: 'ada@example.com' })
    await until(() => document.body.textContent!.includes('Sign in there as ada@example.com.'))
    await click(await button('Start 3-day free trial'))
    expect(open).toHaveBeenCalledExactlyOnceWith('signin')
  })

  it('promises no trial when there is none, and no price it doesn’t know', async () => {
    await pick({ offer: { ...offer, trialDays: null } })
    await button('Get Azaris Cloud')
    expect((await screen()).textContent).not.toMatch(/trial/)
  })

  it('still leads to Cloud when the price can’t be read', async () => {
    const { open } = await pick({ offer: null })
    await click(await button('Continue to Azaris Cloud'))
    expect(open).toHaveBeenCalledExactlyOnceWith('signup')
  })

  it('goes straight to Cloud for someone who is signed in there', async () => {
    const { popup } = await pick({ known: true })
    await until(() => popup.mock.calls.length)
    expect(popup).toHaveBeenCalledExactlyOnceWith('/__azaris/cloud/app', '_blank', 'noopener,noreferrer')
    expect(document.querySelector('[aria-labelledby=cloud-title]')).toBeNull()
  })
})

it('keeps the menu of workspaces in a browser', async () => {
  await show('/app/chat/default', { mode: 'managed' })
  expect(workspaces()).not.toBeNull()
  await click('Account')
  expect(menu()).toEqual(['Settings', 'Usage', 'Send feedback'])
})
