// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { openOverlay } from '../../app/overlays'
import { startStore } from '../../app/store'
import { Overlays } from '../../frame/Screens'
import type { AppsMock } from '../../mock/apps'
import { sampleData } from '../../mock/server'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import type { Account } from './api'

let server: ReturnType<typeof start>
async function show(apps: AppsMock = {}, view: { id?: string; query?: string; fromTalk?: boolean } = {}) {
  server = start({ ...sampleData(), mode: 'managed', apps })
  await startStore()
  openOverlay({ kind: 'plugins', ...view })
  render(<Overlays/>)
  await until(() => page.querySelector('[aria-label="Search apps"]') && !page.querySelector('[aria-label=Loading]'))
}
const boxes = () => page.querySelectorAll<HTMLElement>('[role=dialog]')
const card = () => until(() => boxes()[1])
const tiles = () => [...page.querySelectorAll('[data-tile]')].map(t => t.textContent)
const tile = (name: string) => [...page.querySelectorAll<HTMLElement>('[data-tile]')].find(t => t.querySelector('[data-tile-name]')!.textContent === name)!
const field = (name: string, within: ParentNode = page) => within.querySelector<HTMLInputElement>(`[name="${name}"]`)!
const sent = (action: string) => server.calls.filter(c => c.path === '/api/apps' && c.body?.action === action).map(c => c.body)
const flip = (label: string) => page.querySelector<HTMLElement>(`[role=switch][aria-label="${label}"]`)!
/** The switch that lets an app do more. */
const allow = (within: ParentNode) => [...within.querySelectorAll<HTMLElement>('input[type=checkbox]')].at(-1)!
const searchBox = () => page.querySelector<HTMLInputElement>('[aria-label="Search apps"]')!
const search = (words: string) => type(searchBox(), words)
const dot = '[data-connected-dot]'

afterEach(() => { unmount(); stop() })

it('shows every app with who can use it, and finds more by any word', async () => {
  await show(sampleData().apps)
  expect(tile('GitHub').querySelector(dot)).toBeTruthy()
  expect(tile('GitHub').textContent).toContain('Product & code')
  expect(tile('Notion').textContent).toContain('Atlas only')
  expect(tile('Trello').querySelector(dot)).toBeTruthy()
  expect(tile('Gmail').textContent).toContain('Google Workspace')
  expect(tiles().some(t => t!.includes('Zotero'))).toBe(false)
  const count = Number(/\d+/.exec(find(/^Browse all \d+ apps$/)!.textContent!)![0])
  await click(/^Browse all/)
  expect(tiles()).toHaveLength(count)
  await search('citation nothing')
  expect(page.textContent).toContain('No apps match “citation nothing”')
  await search('zot')
  expect(tiles()).toHaveLength(1)
  expect(tile('Zotero').textContent).toContain('Work & docs')
  await search('slack')
  await click('Go to Ways to talk')
  await until(() => page.textContent!.includes('How do you want to talk to Atlas?'))
})

it('connects an app with its own key, and says it works from the next message', async () => {
  await show({}, { id: 'notion' })
  const box = await card()
  expect(find('Disconnect Notion', box)).toBeUndefined()
  await click('Connect', box)
  expect(box.textContent).toContain('Paste your Notion integration token.')
  await type(field('token'), 'wrong')
  await click('Connect', box)
  await until(() => box.textContent!.includes('This key was refused.'))
  await type(field('token'), 'ntn_good')
  await click('Connect', box)
  await until(() => box.textContent!.includes('Your agents can use it from their next message.'))
  expect(sent('connect').at(-1)).toEqual({ action: 'connect', app: 'notion', values: { token: 'ntn_good' } })
  expect(field('token').value).toBe('')
  expect(box.textContent).toContain('Stored — leave blank to keep')
  await click('Disconnect Notion', box)
  await until(() => !page.querySelector(dot))
})

it('says how to set an app up, with its addresses as links and no offer to do it for you', async () => {
  await show({}, { id: 'spotify' })
  const box = await card()
  expect(box.querySelector<HTMLAnchorElement>('ol a')!.href).toBe('https://developer.spotify.com/dashboard')
  expect(box.querySelector('ol')!.textContent).toContain('Sign in to the Spotify developer dashboard  and add this Redirect URI: http://127.0.0.1:3212/api/apps/return')
  expect(box.textContent).not.toMatch(/browser|your agent do it/i)
  unmount(); stop()
  await show({}, { id: 'zoom' })
  expect([...(await card()).querySelectorAll('[data-scopes] code')].map(c => c.textContent)).toEqual(['meeting:read:meeting:admin'])
})

it('lets the owner choose which agents use an app', async () => {
  await show(sampleData().apps, { id: 'notion' })
  await card()
  expect(flip('Notion for Atlas').ariaChecked).toBe('true')
  expect(flip('Notion for Fern').ariaChecked).toBe('false')
  await click(flip('Notion for Fern'))
  await until(() => sent('access').length === 1)
  expect(sent('access')[0]).toMatchObject({ account: 'notion', access: { later: false, agents: { default: true, fern: true } } })
  await until(() => flip('Notion for Fern').ariaChecked === 'true')
  await click(flip('Notion for agents you add later'))
  await until(() => sent('access').length === 2)
})

it('keeps several accounts apart, each with its own name and agents', async () => {
  await show(sampleData().apps, { id: 'github' })
  const box = await card()
  expect(box.textContent).toContain('up to 5')
  await click('Label', box)
  const name = box.querySelector<HTMLInputElement>('[aria-label=Label]')!
  await type(name, 'Studio')
  await act(async () => { name.focus(); name.blur() })
  await until(() => sent('rename').length === 1)
  await click('Add another account', box)
  await type(field('token'), 'ghp_two')
  await type(field('label'), 'Home')
  await click(flip('This GitHub account for Atlas'))
  await click('Connect', box)
  await until(() => sent('access').length === 1)
  expect(sent('connect')[0]).toMatchObject({ app: 'github', label: 'Home', values: { token: 'ghp_two' } })
  expect(sent('access')[0]).toMatchObject({ access: { later: true, agents: { default: false } } })
  await until(() => box.querySelectorAll('[data-account]').length === 2)
  expect(box.textContent).toContain('2 accounts connected')
})

it('keeps every account an upgrade left in reach', async () => {
  const kits = [{ id: 'trello', connected: true, allow: false, switch: 'Allow deleting and clearing', what: 'delete or clear data' }]
  const accounts: Account[] = [
    { id: 'notion', app: 'notion', tools: 9, saved: ['token'], access: { later: false, agents: { default: true } } },
    { id: 'notion_2', app: 'notion', label: 'Notion 2', tools: 9, saved: ['token'], problem: 'Notion refused this key.', reconnect: true, access: { later: false, agents: { fern: true } } },
    { id: 'composio_connect', app: 'composio_connect', tools: 6, toolkits: [] }, { id: 'composio_connect_2', app: 'composio_connect', label: 'Fern’s', tools: 6, toolkits: kits },
  ]
  await show({ accounts }, { id: 'notion' })
  const box = await card()
  expect(box.textContent).toContain('Notion refused this key.')
  await click('Edit', box.querySelectorAll<HTMLElement>('[data-account]')[1])
  await type(field('token'), 'ntn_new')
  await click('Reconnect', box)
  await until(() => sent('connect').length === 1)
  expect(sent('connect')[0]).toMatchObject({ account: 'notion_2', values: { token: 'ntn_new' } })
  await click('Disconnect Notion 2', box)
  await until(() => sent('disconnect').length === 1)
  expect(sent('disconnect')[0]).toMatchObject({ account: 'notion_2' })
  unmount()
  await show({ accounts }, { id: 'trello' })
  await click(allow(await card()))
  await until(() => sent('switch').length === 1)
  expect(sent('switch')[0]).toMatchObject({ account: 'composio_connect_2', toolkit: 'trello' })
})

it('asks only for what the chosen way to connect needs, and starts read-only', async () => {
  await show({}, { id: 'shopify' })
  const box = await card()
  const reads = box.querySelector<HTMLInputElement>('input[type=checkbox]')!
  expect(reads.checked).toBe(true)
  expect(field('client_id')).toBeTruthy()
  expect(field('access_token')).toBeNull()
  await type(field('client_id'), 'left over')
  const method = box.querySelector<HTMLSelectElement>('select')!
  await act(async () => { method.value = 'access_token'; method.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(field('client_id')).toBeNull()
  await type(field('store_domain'), 'a.myshopify.com')
  await click('Connect', box)
  expect(box.textContent).toContain('Paste your Shopify admin API access token.')
  await type(field('access_token'), 'shpat_1')
  await click('Connect', box)
  await until(() => sent('connect').length === 1)
  expect(sent('connect')[0]).toMatchObject({ values: { auth_method: 'access_token', access_token: 'shpat_1', store_domain: 'a.myshopify.com' } })
  expect((sent('connect')[0]!.values as object)).not.toHaveProperty('client_id')
})

it('offers trading limits only once orders are allowed', async () => {
  await show({ accounts: [{ id: 'kalshi', app: 'kalshi', tools: 9, checked: 1, values: { key_id: 'k' }, saved: ['private_key'] }] }, { id: 'kalshi' })
  const box = await card()
  expect(field('trade_mode')).toBeNull()
  await click(allow(box))
  const mode = await until(() => box.querySelector<HTMLSelectElement>('[name=trade_mode]'))
  expect(field('max_order')).toBeNull()
  await act(async () => { mode.value = 'auto'; mode.dispatchEvent(new Event('change', { bubbles: true })) })
  await type(field('max_order'), '20')
  await type(field('max_day'), '50')
  await click('Verify and save', box)
  await until(() => sent('connect').length === 1)
  expect(sent('connect')[0]).toMatchObject({ values: { trade_mode: 'auto', max_order: '20', max_day: '50' } })
})

it('leaves the risky tools off until their switch is on', async () => {
  await show({}, { id: 'supabase' })
  const box = await card()
  await type(field('token'), 'sbp_1')
  await type(field('project_ref'), 'abcdefghijkl')
  await click(allow(box))
  await click('Connect', box)
  await until(() => sent('connect').length === 1)
  expect(sent('connect')[0]).toMatchObject({ on: true })
})

it('says on the card how each connection is doing', async () => {
  await show({ accounts: [{ id: 'supabase', app: 'supabase', tools: 9, values: { project_ref: 'abcdefghijkl' } }, { id: 'supabase_2', app: 'supabase', tools: 9, allow: true, values: { project_ref: 'mnopqrstuvwx' } },
    { id: 'kalshi', app: 'kalshi', tools: 9, checked: 1 }, { id: 'notion', app: 'notion', tools: 9, checked: 1 }] }, { id: 'supabase' })
  const pills = async () => [...(await card()).querySelectorAll('.rounded-full.border.px-2')].map(p => p.textContent)
  expect(await pills()).toEqual(['Connected', 'Read-only', 'Can change data'])
  for (const [id, pill] of [['kalshi', 'Last check passed'], ['notion', 'Connected']]) {
    unmount()
    await show({ accounts: [{ id, app: id, tools: 9, checked: 1 }] }, { id: id })
    expect(await pills()).toEqual([pill])
  }
})

it('signs in on the app’s own page and finishes when the server says so', async () => {
  const tab = { opener: 1, closed: false, location: { href: '' }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  await show({}, { id: 'plaud' })
  const box = await card()
  await click('Connect with Plaud', box)
  await until(() => box.textContent!.includes('Approve access in the tab that opened.'))
  expect(tab.location.href).toBe('https://example.com/authorize')
  expect(tab.opener).toBeNull()
  act(() => server.emit({ type: 'apps', app: 'plaud', error: 'Plaud said no.' }))
  await until(() => box.textContent!.includes('Plaud said no.'))
  await click('Connect with Plaud', box)
  await until(() => box.querySelector('[data-signing-in]'))
  act(() => server.emit({ type: 'apps', app: 'plaud', account: 'plaud' }))
  await until(() => box.textContent!.includes('Connected. Your agents can use it'))
})

it('reaches the other apps through the owner’s Composio account', async () => {
  const tab = { opener: 1, closed: false, location: { href: '' }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  await show({}, { id: 'jira' })
  const box = await card()
  expect(box.textContent).toContain('Atlas will be able to')
  await click('Use a consumer key instead', box)
  await click('Connect Jira', box)
  expect(box.textContent).toContain('Paste your Composio consumer key.')
  await type(field('api_key'), 'ck_1')
  await click('Connect Jira', box)
  await until(() => tab.location.href === 'https://example.com/connect')
  expect(sent('connect')[0]).toMatchObject({ app: 'composio_connect', values: { api_key: 'ck_1' } })
  expect(sent('composio')[0]).toMatchObject({ toolkit: 'jira' })
})

it('signs in to Composio without a key, then connects the app', async () => {
  const tab = { opener: 1, closed: false, location: { href: '' }, close: vi.fn() }
  vi.stubGlobal('open', () => tab)
  await show({}, { id: 'jira' })
  const box = await card()
  expect(field('api_key')).toBeNull()
  expect(box.textContent).toContain('Composio will call Azaris unverified')
  await click('Sign in with Composio', box)
  await until(() => box.textContent!.includes('Approve access in the tab that opened.'))
  expect(tab.location.href).toBe('https://example.com/authorize')
  expect(sent('sign-in')[0]).toMatchObject({ app: 'composio_connect', origin: window.location.origin })
  act(() => server.emit({ type: 'apps', app: 'composio_connect', error: 'Composio said no.' }))
  await until(() => box.textContent!.includes('Composio said no.'))
  await click('Sign in with Composio', box)
  await until(() => box.querySelector('[data-signing-in]'))
  // The other tab finished it.
  await fetch('/api/apps', { method: 'POST', body: JSON.stringify({ action: 'connect', app: 'composio_connect' }) })
  act(() => server.emit({ type: 'apps', app: 'composio_connect', account: 'composio_connect' }))
  await until(() => box.textContent!.includes('Composio is connected. Next, connect Jira.'))
  await click('Connect Jira', box)
  await until(() => tab.location.href === 'https://example.com/connect')
  expect(box.textContent).toContain('Sign in to Jira in the tab that opened')
  expect(sent('composio')[0]).toMatchObject({ account: 'composio_connect', toolkit: 'jira', on: true })
  // Asking whether it worked must not start another one.
  await click('I signed in', box)
  await until(() => sent('composio').length === 2)
  expect(sent('composio')[1]).toMatchObject({ toolkit: 'jira', on: false })
})

it('offers the sign-in on the Composio card, and again when it ended', async () => {
  vi.stubGlobal('open', () => null)
  await show({}, { id: 'composio_connect' })
  let box = await card()
  await click('Sign in with Composio', box)
  await until(() => sent('sign-in').length === 1)
  expect(sent('sign-in')[0]).toMatchObject({ app: 'composio_connect' })
  await click('Use a consumer key instead', box)
  expect(field('api_key')).toBeTruthy()
  const ended = { id: 'composio_connect', app: 'composio_connect', tools: 6, signedIn: true, reconnect: true, problem: 'Composio ended this sign-in.', toolkits: [{ id: 'trello', connected: true, allow: false, switch: 'Allow deleting', what: 'delete data' }] }
  for (const [id, button] of [['composio_connect', 'Reconnect'], ['trello', 'Sign in with Composio']]) {
    unmount(); stop()
    vi.stubGlobal('open', () => null)
    await show({ accounts: [ended] }, { id: id })
    box = await card()
    expect(box.textContent).toContain('Composio ended this sign-in.')
    await click(button, box)
    await until(() => sent('sign-in').length === 1)
    expect(sent('sign-in')[0]).toMatchObject({ account: 'composio_connect' })
  }
  // A saved key keeps its card.
  unmount(); stop()
  await show(sampleData().apps, { id: 'composio_connect' })
  box = await card()
  expect(field('api_key')).toBeTruthy()
  expect(find('Sign in with Composio instead', box)).toBeTruthy()
})

it('has a delete switch and an access list for an app inside Composio', async () => {
  await show(sampleData().apps, { id: 'trello' })
  const box = await card()
  expect(box.textContent).toContain('Atlas can')
  await click(allow(box))
  await until(() => sent('switch').length === 1)
  expect(sent('switch')[0]).toMatchObject({ account: 'composio_connect', toolkit: 'trello', on: true })
  await click(flip('Trello for Fern'))
  await until(() => sent('access').length === 1)
  expect(sent('access')[0]).toMatchObject({ toolkit: 'trello' })
})

it('adds a server of the owner’s by sign-in or by key', async () => {
  vi.stubGlobal('open', () => null)
  await show(sampleData().apps, { id: 'custom_mcp' })
  const box = await card()
  expect(box.textContent).toContain('Who can use mcp.example.com')
  await click('Secret address or API key', box)
  await type(box.querySelector<HTMLElement>('#custom-mcp-url')!, 'https://tools.example.com/mcp?key=1')
  await click('Connect', box)
  await until(() => box.textContent!.includes('Connected to tools.example.com.'))
  expect(box.textContent).not.toContain('key=1')
  await click('OAuth sign-in', box)
  await type(box.querySelector<HTMLElement>('#custom-mcp-url')!, 'https://b.example.com/mcp')
  await click('Connect', box)
  await until(() => sent('sign-in').length === 1)
  expect(sent('sign-in')[0]).toMatchObject({ app: 'custom_mcp', values: { url: 'https://b.example.com/mcp' }, origin: window.location.origin })
})

it('connects mailboxes, with servers only for one it doesn’t know', async () => {
  await show({}, { id: 'email' })
  const box = await card()
  expect(field('imap_host')).toBeNull()
  const provider = box.querySelector<HTMLSelectElement>('select[name=provider]')!
  await act(async () => { provider.value = 'custom'; provider.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(field('imap_host')).toBeTruthy()
  await type(field('email'), 'sam@example.com')
  await type(field('password'), 'pw')
  await click('Connect', box)
  expect(box.textContent).toContain('Enter the IMAP and SMTP servers for this mailbox.')
  await type(field('imap_host'), 'imap.example.com')
  await type(field('smtp_host'), 'smtp.example.com')
  await click('Connect', box)
  await until(() => box.textContent!.includes('Mailbox verified and saved.'))
  expect(box.textContent).toContain('sam@example.com')
})

it('lists what an imported agent used until it is connected again', async () => {
  await show({ ...sampleData().apps, relink: [{ id: 'github', name: 'GitHub' }, { id: 'jira', name: 'Jira' }] })
  const list = page.querySelector('[aria-label="Connections to re-link"]')!
  expect(list.textContent).toContain('1 connection to re-link')
  expect(list.querySelectorAll('[data-done]')).toHaveLength(1)
  await click('Jira', list)
  expect((await card()).textContent).toContain('Connect Jira')
  await click('Close', await card())
  await click('Dismiss')
  await until(() => !page.querySelector('[aria-label="Connections to re-link"]'))
})

it('says plainly when nothing can be connected here', async () => {
  await show({ available: false, reason: 'Apps need the internet, and Local mode has no access to it.' }, { id: 'notion' })
  const box = await card()
  expect(box.textContent).toContain('Local mode has no access')
  expect(box.querySelector('form')).toBeNull()
})

it('turns a link to an app it doesn’t have into a search, and goes back where it came from', async () => {
  await show({}, { id: 'some_new-app' })
  await until(() => searchBox().value === 'some new app')
  unmount(); stop()
  await show({}, { id: 'inkbox', fromTalk: true })
  expect((await card()).textContent).toContain('Inkbox')
  expect(tile('Inkbox')).toBeUndefined()
  await click('Close', await card())
  await until(() => page.textContent!.includes('How do you want to talk to Atlas?'))
})

it('opens a draft for an app that is missing', async () => {
  await show()
  await click('Request an integration')
  const ask = (await until(() => document.querySelector('.fr-feedback')))!
  expect(find('Integration', ask)!.getAttribute('aria-checked') ?? find('Integration', ask)!.getAttribute('aria-pressed')).toBe('true')
})

it('keeps credentials out of the browser’s storage and logs', () => {
  for (const folder of ['.', '../channels']) {
    const at = new URL(folder + '/', import.meta.url)
    for (const file of readdirSync(at).filter(f => /\.tsx?$/.test(f) && !f.includes('.test.')))
      expect(readFileSync(new URL(file, at), 'utf8'), file).not.toMatch(/localStorage|sessionStorage|console\./)
  }
})
