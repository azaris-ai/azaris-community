// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import type { Mode } from '../../api/types'
import { closeOverlay, openOverlay } from '../../app/overlays'
import { startStore } from '../../app/store'
import { issueDraft } from '../../frame/issueDraft'
import { Overlays } from '../../frame/Screens'
import { botName } from '../../host/lib/channels-api'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import { sampleData, type Mock } from '../../mock/server'
import { CHANNEL_TILES } from './channelCatalog'
import { phone } from './IMessageCard'

let server: Mock
afterEach(() => { unmount(); stop() })

const ready = (mode: Mode = 'managed') => { server = start({ ...sampleData(), mode }) }
async function open(id?: string) {
  await startStore()
  openOverlay({ kind: 'talk', id })
  render(<Overlays/>)
  await until(() => page.querySelector('[role=dialog]') && !page.querySelector('[aria-label=Loading]'))
}
const tile = (id: string) => page.querySelector<HTMLElement>(`[data-tile=${id}]`)!
const dot = '[data-connected-dot]'
const card = () => page.querySelectorAll<HTMLElement>('[role=dialog]')[1]
const says = (words: string | RegExp) => until(() => card() && (typeof words === 'string' ? card().textContent!.includes(words) : words.test(card().textContent!)))
const field = (label: string) => {
  const id = [...page.querySelectorAll('label')].find(el => el.textContent!.startsWith(label))!.htmlFor
  return document.getElementById(id) as HTMLInputElement
}
const sent = () => server.calls.filter(c => c.path === '/api/channels' && c.body?.action === 'connect').map(c => c.body)
const telegram = () => server.calls.filter(c => c.path === '/api/telegram' && c.body).map(c => c.body)
const token = '8123456789:AAF' + 'x'.repeat(32)

it('shows every channel, and which ones work', async () => {
  ready()
  server.channels.setChannel('slack', { configured: true, state: 'connected' })
  server.channels.setChannel('buzz', { configured: true, state: 'error', error: 'The relay is down.' })
  server.channels.setChannel('imessage', { configured: true, state: 'starting' })
  server.channels.setTelegram({ connected: true, username: 'atlas_bot' })
  await open()
  await until(() => tile('telegram').querySelector(dot))
  expect([...page.querySelectorAll('[data-tile]')].map(el => el.getAttribute('data-tile'))).toEqual(CHANNEL_TILES.map(t => t.id))
  expect(tile('slack').querySelector(dot)).toBeTruthy()
  expect(tile('buzz').textContent).toContain('Needs attention')
  expect(tile('buzz').querySelector(dot)).toBeNull()
  expect(tile('imessage').querySelector(`${dot}, [data-problem-dot]`)).toBeNull()
  await click(tile('buzz'))
  await says('The relay is down.')
})

it('opens on the channel it was asked for, and says where channels work', async () => {
  for (const [id, name] of [['discord', 'Discord'], ['telegram', 'Telegram']]) {
    ready('replay')
    await open(id)
    await says(name + ' needs an agent that runs in Live')
    expect(card().querySelector('input')).toBeNull()
    unmount(); stop()
  }
})

it('connects Slack, then keeps the tokens to itself', async () => {
  ready()
  await open('slack')
  await until(() => card())
  await type(field('Bot token'), 'xapp-1-wrong')
  expect(card().textContent).toMatch(/app-level token|xoxb-/)
  await type(field('Bot token'), 'xoxb-example-token-1')
  await says('@atlas in Garden Club')
  await type(field('App-level token'), 'xapp-example-token-1')
  expect(card().textContent).toContain('You: @sam')
  await click('Change')
  await type(field('Your Slack member ID'), 'U0EXAMPLE')
  await type(field('Other people'), 'U0EXAMPLE2, U0EXAMPLE3')
  await click(await until(() => card().querySelector<HTMLElement>('input[type=checkbox]')))
  await click('Connect')
  await until(() => !card())
  expect(sent()).toEqual([expect.objectContaining({ channel: 'slack', owner: 'U0EXAMPLE', people: ['U0EXAMPLE2', 'U0EXAMPLE3'], open: ['C1'] })])
  await until(() => tile('slack').querySelector(dot))

  await click(tile('slack'))
  expect(field('Bot token').value).toBe('')
  await click('Advanced')
  await type(field('User OAuth token'), 'xoxb-example-token-1')
  expect(card().textContent).toContain('starts with xoxp-')
  await type(field('User OAuth token'), 'xoxp-example-token-1')
  expect(card().textContent).toContain('They can ask Atlas to use the apps you’ve connected.')
  await click('Save changes')
  await until(() => sent().length === 2)
  await says('reads and searches Slack as you')
  expect(field('User OAuth token').value).toBe('')
  expect(sent()[1]).toMatchObject({ token: '', appToken: '', userToken: 'xoxp-example-token-1', owner: 'U0EXAMPLE', people: ['U0EXAMPLE2', 'U0EXAMPLE3'], open: ['C1'] })
  await click('Disconnect')
  await until(() => !tile('slack').querySelector(dot))
  expect(JSON.stringify(localStorage) + page.innerHTML).not.toContain('example-token-1')
})

it('connects Discord with a token alone, offers the invite, and keeps every rule', async () => {
  ready()
  await open('discord')
  await until(() => card())
  await click('Connect')
  expect(card().textContent).toContain('Bot token is required.')
  await type(field('Bot token'), 'example-discord-token')
  await click('Connect')
  const invite = await until(() => find('Add to your server') as HTMLAnchorElement)
  expect(invite.href).toMatch(/^https:\/\/discord\.com\//)
  expect(card().textContent).toMatch(/recognised as @sam/)
  const home = await until(() => [...card().querySelectorAll('select')].find(s => [...s.options].some(o => o.text === '#planning')))
  expect(home.options[0].text).toBe('Your DM with the bot')
  expect([...home.options].find(o => o.text === '#planning')!.value).toBe('323456789012345678')
  await click(/^Advanced/)
  await type(field('Allowed channel IDs'), '323456789012345678')
  await click('Save changes')
  await until(() => sent().length === 2)
  // The owner Discord named goes along: a save says everything.
  expect(sent()[1]).toMatchObject({ token: '', owner: expect.stringMatching(/^\d+$/), places: ['323456789012345678'], everyMessage: false, inChannel: false, replyStyle: '', mentions: {}, home: '' })
})

it('asks for the owner’s own key before a Buzz community can be opened', async () => {
  ready()
  await open('buzz')
  await until(() => card())
  await type(field('Agent private key'), 'nsec1example')
  await type(field('Community relay URL'), 'https://garden.communities.buzz.xyz')
  await click('Connect')
  expect(card().textContent).toContain('Add your own npub.')
  await type(field('Your npub'), 'npub1sam')
  await click('Connect')
  await until(() => sent().length === 1)
  expect(sent()[0]).toMatchObject({ channel: 'buzz', token: 'nsec1example', address: 'https://garden.communities.buzz.xyz', owner: 'npub1sam', anyone: false, people: [] })
})

it('opens a WhatsApp number to customers only by choice', async () => {
  ready()
  await open('whatsapp_cloud')
  await says('It can’t use your files, accounts or browser in these chats.')
  await type(field('Phone number ID'), '106540352242922')
  await type(field('Permanent access token'), 'example-token')
  await type(field('App secret'), 'example-secret')
  await click('Connect')
  await says('azaris_example')
  expect(sent()[0]).toMatchObject({ anyone: true, address: '106540352242922', appToken: 'example-secret' })
  await type(field('Your tunnel’s address'), 'https://agent.example.com/x')
  expect(card().textContent).toContain('https://agent.example.com/hooks/whatsapp/')
})

it('walks from no Telegram to a chat with the agent', async () => {
  ready()
  await open('telegram')
  await says('You need Telegram')
  expect(card().querySelector('input')).toBeNull()
  await click('I have Telegram')
  await says('Do you already have a bot?')
  await click(/^Create a new bot/)
  await says('Create Atlas\'s line with BotFather')
  await click('I have the token')
  const input = card().querySelector('input')!
  await type(input, '8123456789:short')
  await says('Incomplete bot token')
  expect(telegram()).toEqual([])
  await type(input, token)
  await says('Last step — say hello to Atlas')
  expect(telegram()).toEqual([{ action: 'configure', token }])
  expect(page.innerHTML).not.toContain(token)
  expect((find('Open @Atlas_example_bot') as HTMLAnchorElement).href).toBe('https://t.me/Atlas_example_bot?start=ABCD2345')

  server.channels.setTelegram({ connected: true, pairing: false, owner: 42, ownerName: 'sam' })
  await says('Atlas just texted you.')
  await click('Got it')
  await until(() => !card() && tile('telegram').querySelector(dot))
  await click(tile('telegram'))
  await says('(paired to @sam)')
})

it('goes on where the Telegram setup was, and skips a step already done', async () => {
  ready()
  localStorage.setItem('azaris:has-telegram', '1')
  await open('telegram')
  await says('Do you already have a bot?')
  expect(find('Back')).toBeUndefined()
  closeOverlay()
  unmount()
  server.channels.setTelegram({ pairing: true, username: 'atlas_bot', code: 'ABCD2345', link: 'https://t.me/atlas_bot?start=ABCD2345' })
  await open('telegram')
  await says('Waiting for your tap')
})

it('says who Telegram answers once connected, and saves a change', async () => {
  ready()
  server.channels.setTelegram({ connected: true, pairingID: 'pair', username: 'atlas_bot', people: [5487602007] })
  await open('telegram')
  await says(/Connected\s+— Atlas texts you as @atlas_bot/)
  expect(find('Save')).toBeUndefined()
  const people = await until(() => field('Other people who can talk to Atlas'))
  expect(people.value).toBe('5487602007')
  expect(card().textContent).toContain('They can’t approve anything')
  await type(people, '5487602007, @sam')
  await click('Save')
  await says('"@sam" isn\'t a Telegram user ID')
  await type(people, '5487602007, 123456789')
  await click('Save')
  await until(() => !find('Save'))
  expect(telegram()).toEqual([{ action: 'rules', pairingID: 'pair', people: [5487602007, 123456789] }])
  await click('Disconnect')
  await says(/You need Telegram|already have a bot/)
})

it('takes the same Telegram token again after it failed', async () => {
  ready()
  localStorage.setItem('azaris:has-telegram', '1')
  const works = globalThis.fetch
  let down = true
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) => down && path === '/api/telegram' && init?.method === 'POST'
    ? Promise.resolve(new Response('{"error":"Couldn’t reach Telegram."}', { status: 502, headers: { 'Content-Type': 'application/json' } })) : works(path, init))
  await open('telegram')
  await says('Do you already have a bot?')
  await click(/^Connect an existing bot/)
  const input = card().querySelector('input')!
  await type(input, token)
  await says('Couldn’t reach Telegram.')
  await type(input, '')
  await type(input, token)
  await says('Couldn’t reach Telegram.')
  down = false
  await click('Try again')
  await says('Last step — say hello to Atlas')
})

it('names a bot Telegram takes', () => {
  for (const name of ['A very long name'.repeat(5), '🚀', 'Atlas']) expect(botName(name)).toMatch(/^[A-Za-z][A-Za-z0-9_]{3,27}_bot$/)
})

it('reads a phone number the way people write it', () => {
  expect(phone('(555) 010-0199')).toBe('+15550100199')
  expect(phone('+44 20 7946 0991')).toBe('+442079460991')
  expect(phone(' ')).toBe('')
})

it('offers a feedback draft without sending any data', async () => {
  ready()
  await open()
  expect(page.textContent).toContain('Request an app')
  const text = 'Please support app A & B\n#more context'
  const url = new URL(issueDraft('Integration', text))
  expect(url.origin + url.pathname).toBe('https://github.com/azaris-ai/azaris-community/issues/new')
  expect(url.searchParams.get('body')).toBe(text)
  expect(url.searchParams.get('title')).not.toContain('more context')
})
