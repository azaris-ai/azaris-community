// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Status } from '../../api/types'
import { setEnabled, setSpeakWait } from '../../app/preferences'
import { chatPath, getRoute, navigate, useRoute } from '../../app/router'
import { startStore, useStatus } from '../../app/store'
import { uuid, type MockOptions } from '../../mock/server'
import { click, find, page, press, render, start, stop, type, unmount, until } from '../../mock/testing'
import { Conversation } from './Conversation'

// The cockpit moves all the time, which has tests of its own (shared/lib/speak-cockpit.test.tsx).
vi.mock('@/app/app/azaris/azaris-surface', () => ({
  AzarisSurface: ({ onExit, bar, children }: { onExit: () => void; bar: ReactNode; children: ReactNode }) =>
    <div data-testid="cockpit"><button onClick={onExit}>EXIT</button>{bar}<div data-testid="drawer">{children}</div></div>,
}))

const id = uuid(1)

/** A microphone and a loudspeaker. A sentence takes this long to say. */
let playing = 5
/** What is being said, to end it by hand. */
let sounding: (() => void) | undefined
let node: { port: { onmessage: (e: { data: { samples: Int16Array; level: number } }) => void } } | undefined
let refused: string | undefined
const tracks: { stopped: boolean; onended?: () => void }[] = []
class Audio {
  sampleRate = 48000
  destination = {}
  audioWorklet = { addModule: async () => {} }
  resume = async () => {}
  close = async () => {}
  decodeAudioData = async () => ({})
  createMediaStreamSource = () => ({ connect: (to: unknown) => to })
  createBufferSource() {
    let timer: ReturnType<typeof setTimeout>
    const done = () => { sounding = undefined; clearTimeout(timer) }
    const source = { connect() {}, onended: () => {}, start() { sounding = () => { done(); source.onended() }; timer = setTimeout(sounding, playing) }, stop: done }
    return source
  }
}
beforeEach(() => {
  playing = 5
  refused = node = sounding = undefined
  tracks.length = 0
  vi.stubGlobal('AudioContext', Audio)
  vi.stubGlobal('AudioWorkletNode', class { port = { onmessage() {} }; constructor() { node = this as never } connect(to: unknown) { return to } })
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { async getUserMedia() {
    if (refused) throw Object.assign(Error(), { name: refused })
    const track = { stopped: false, stop() { this.stopped = true } }
    tracks.push(track)
    return { getTracks: () => [track] }
  } } })
})
afterEach(() => {
  unmount()
  stop()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

/** Sound of this loudness, faster than it could be said. */
const sound = (ms: number, level: number) => act(async () => {
  for (let i = 0; i < ms / 32; i++) {
    node!.port.onmessage({ data: { samples: new Int16Array(4).fill(level * 1e4), level } })
    if (i % 8 === 0) await new Promise(resolve => setTimeout(resolve))
  }
})
const words = async (ms = 1000) => { await sound(ms, .1); await sound(1000, .0005) }

/** Wait with the microphone on. */
async function quiet(check: () => unknown) {
  for (let i = 0; !check(); i++) {
    if (i > 500) throw Error('Timed out waiting for ' + check + ' with ' + pill())
    await sound(64, .0005)
  }
}

function Page() {
  const status = useStatus(), { page } = useRoute()
  return status ? <Conversation key={page} speak={page === 'speak'} agent="default" id={id} name="Atlas" status={status as Status}/> : null
}
async function show(options: MockOptions = {}, first = 'Message') {
  const server = start({ voice: {}, ...options })
  await startStore()
  render(<Page/>)
  await until(() => find(first))
  return server
}
const box = () => find('Message') as HTMLTextAreaElement
const text = () => page.textContent!
const has = (label: string) => !!page.querySelector(`[aria-label="${label}"]`)
const call = () => page.querySelector<HTMLElement>('[data-testid=call-pill]')
const pill = () => call()?.textContent ?? ''
const sent = (server: ReturnType<typeof start>) => server.calls.filter(c => c.path === '/api/chat').map(c => c.body as Record<string, unknown>)

it('has no voice where the server has none or the browser can’t listen', async () => {
  await show({ voice: undefined })
  expect(has('Dictate a message') || has('Speak with your agent')).toBe(false)
  expect(has('Send')).toBe(true)
  unmount()
  stop()
  Reflect.deleteProperty(navigator, 'mediaDevices')
  await show()
  await until(() => has('Send'))
  expect(has('Dictate a message')).toBe(false)
})

it('puts what is said after what was typed, and sends nothing by itself', async () => {
  const server = await show({ voice: { hears: ['Remind me', 'Remind me to call Sam.', 'at noon.'] } })
  await until(() => has('Dictate a message'))
  await type(box(), 'Hi!')
  expect(has('Speak with your agent')).toBe(false)
  await click('Dictate a message')
  await until(() => has('Stop dictating') && node)
  await sound(300, .0005)
  await words()
  await until(() => box().value === 'Hi! Remind me to call Sam.')
  await words(500)
  await until(() => box().value === 'Hi! Remind me to call Sam. At noon.')
  await press(box(), 'Escape')
  await until(() => has('Dictate a message'))
  expect(tracks.every(t => t.stopped)).toBe(true)
  expect(sent(server)).toEqual([])
  expect(server.calls.some(c => c.path === '/api/voice/hear')).toBe(true)
})

it('waits for the last words before it sends', async () => {
  const server = await show({ voice: { hears: ['Call Sam', 'Call Sam today.'] } })
  await until(() => has('Dictate a message'))
  await click('Dictate a message')
  await until(() => node && has('Stop dictating'))
  await sound(300, .0005)
  await sound(1000, .1)
  await until(() => box().value === 'Call Sam')
  await sound(200, .1)
  await press(box(), 'Enter')
  await until(() => sent(server).length === 1)
  expect(sent(server)[0].message).toBe('Call Sam today.')
  expect(has('Stop dictating')).toBe(false)
})

it('says why it can’t listen', async () => {
  refused = 'NotAllowedError'
  await show()
  await until(() => has('Dictate a message'))
  await click('Dictate a message')
  await until(() => page.querySelector('[role=alert]')?.textContent!.includes('blocking the microphone'))
  expect(has('Dictate a message')).toBe(true)
})

it('explains the download first and shows how far it is', async () => {
  const server = await show({ voice: { state: 'off' } })
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => document.body.textContent!.includes('Talk with your agents'))
  expect(document.body.textContent).toContain('about 1 GB')
  expect(node).toBeUndefined()
  await click('Download', document.body)
  await until(() => document.querySelector('[role=progressbar]'))
  await until(() => document.body.textContent!.includes('Voice is ready'))
  expect(server.calls.filter(c => c.path === '/api/voice' && c.method === 'POST').map(c => (c.body as { action: string }).action)).toEqual(['install'])
}, 20_000)

it('talks: sends what was said, reads the reply out and listens again', async () => {
  const server = await show({ voice: { hears: ['What is next?', 'What is next?', 'Thanks a lot.'] }, reply: () => ({ text: 'Two meetings. **Sam** comes at nine.' }) })
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await sound(300, .0005)
  await words(1200)
  await quiet(() => sent(server).length === 1)
  expect(sent(server)[0]).toMatchObject({ message: 'What is next?', voice: true, suggestions: false })
  await until(() => server.calls.filter(c => c.path === '/api/voice/speak').length === 2)
  expect(server.calls.filter(c => c.path === '/api/voice/speak').map(c => (c.body as { text: string }).text)).toEqual(['Two meetings.', 'Sam comes at nine.'])
  await until(() => pill().includes('Listening'))
  await sound(600, .0005)
  await words(300)
  await quiet(() => sent(server).length === 2)
  expect(sent(server)[1].message).toBe('Thanks a lot.')
  await click('Hang up')
  expect(pill()).toBe('')
  expect(tracks.every(t => t.stopped)).toBe(true)
})

it('waits for the button when a turn ends with one', async () => {
  const server = await show({ voice: { hears: ['Call Sam.', 'Then call Kim.'] }, agents: [{ id: 'default', name: 'Atlas', color: '#22c55e' }] })
  setSpeakWait('manual')
  setEnabled('agent-colors', true)
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  expect(call()!.innerHTML).toContain('#4ade80')
  await sound(300, .0005)
  await words(400)
  await sound(6000, .0005)
  await words(400)
  await sound(6000, .0005)
  expect(sent(server)).toEqual([])
  await click('Send', call()!)
  await quiet(() => sent(server).length === 1)
  expect(sent(server)[0].message).toBe('Call Sam. Then call Kim.')
})

it('tidies up what was dictated, but not what was changed since', async () => {
  const server = await show({ voice: { hears: ['Um call', 'Um call Sam.'], tidied: 'Call Sam.' } })
  setEnabled('tidy-dictation', true)
  await until(() => has('Dictate a message'))
  await type(box(), 'Hi!')
  await click('Dictate a message')
  await until(() => has('Stop dictating') && node)
  await sound(300, .0005)
  await words()
  await until(() => box().value === 'Hi! Um call Sam.')
  await click('Stop dictating')
  await until(() => box().value === 'Hi! Call Sam.')
  expect(server.calls.filter(c => c.path === '/api/voice/tidy').map(c => c.body)).toEqual([{ text: 'Um call Sam.' }])
})

it('stops for a question but not for “okay”', async () => {
  const server = await show({ voice: { hears: ['Go on.', 'Okay.', 'Wait, what about Friday?', 'Wait, what about Friday?'] }, reply: m => ({ text: m === 'Go on.' ? 'One long story about the garden. It goes on. And on.' : 'Friday is free.' }) })
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await sound(300, .0005)
  playing = 100_000
  await words(300)
  await quiet(() => pill().includes('Speaking'))
  await words(300) // okay
  expect(pill()).toContain('Speaking')
  await words(1200)
  await quiet(() => sent(server).length === 2)
  expect(sent(server)[1].message).toBe('Wait, what about Friday?')
  await until(() => server.calls.some(c => c.path === '/api/voice/speak' && (c.body as { text: string }).text === 'Friday is free.'))
})

it('pauses when the microphone goes away, and ends with the page', async () => {
  await show()
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await act(async () => tracks[0].onended!())
  await until(() => pill().includes('disconnected'))
  await click('Resume the call')
  await until(() => pill().includes('Listening'))
  await click('Mute')
  expect(pill()).toContain('Muted')
  unmount()
  expect(tracks.every(t => t.stopped)).toBe(true)
})

it('reads a reply aloud and stops', async () => {
  playing = 100_000
  const server = await show({ reply: () => ({ text: 'All done.' }) })
  await until(() => has('Send') || has('Dictate a message'))
  await type(box(), 'Go')
  await press(box(), 'Enter')
  await until(() => text().includes('Listen'))
  await click('Listen')
  await until(() => page.querySelector('[data-playing=now]'))
  expect(server.calls.find(c => c.path === '/api/voice/speak')!.body).toMatchObject({ text: 'All done.', agent: 'default' })
  await click('Stop')
  expect(page.querySelector('[data-playing]')).toBeNull()
})

const answers = (server: ReturnType<typeof start>) => server.calls.filter(c => c.path === '/api/respond').map(c => c.body.answer)
const spoken = (server: ReturnType<typeof start>) => server.calls.filter(c => c.path === '/api/voice/speak').map(c => (c.body as { text: string }).text)

/** A conversation where the first words make the agent ask for something. */
async function asked(ask: object, hears: string[]) {
  const server = await show({ voice: { hears: ['Go on.', ...hears] }, reply: m => m === 'Go on.' ? { text: 'All done.', ask } : { text: 'Fine.' } })
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await sound(300, .0005)
  playing = 100_000
  await words(300)
  await quiet(() => sounding)
  return server
}
const erase = { label: 'Run a command', detail: 'rm -r build', plain: 'It will delete files.' }

it('says yes for a spoken yes, but only for one after the question', async () => {
  const server = await asked(erase, ['Yes.'])
  await until(() => spoken(server).length)
  expect(spoken(server)[0]).toBe('It will delete files. Say yes to approve, or no to cancel.')
  expect(pill()).toContain('say yes or no')
  // Somebody talks while it is read. Nothing is even written down.
  const before = server.calls.filter(c => c.path === '/api/voice/hear').length
  await words(1200)
  await sound(2000, .0005)
  expect(server.calls.filter(c => c.path === '/api/voice/hear').length).toBe(before)
  expect(answers(server)).toEqual([])
  playing = 5
  await act(async () => sounding!())
  await sound(300, .0005)
  await words(300)
  await quiet(() => answers(server).length)
  expect(answers(server)).toEqual(['once'])
  await until(() => spoken(server).includes('All done.'))
  expect(sent(server)).toHaveLength(1)
})

it('takes a no, and leaves the card alone for anything unclear', async () => {
  const server = await asked({ ...erase, unclear: true }, ['I will think about whether to say yes.', 'No, don’t.'])
  await until(() => spoken(server).length)
  expect(spoken(server).join(' ')).toContain('It may do more than that.')
  playing = 5
  await act(async () => sounding!())
  await until(() => !sounding)
  await sound(300, .0005)
  await words(300)
  await quiet(() => sent(server).length === 2)
  expect(sent(server)[1]).toMatchObject({ message: 'I will think about whether to say yes.' })
  expect(sent(server)[1].steer).toBeUndefined()
  expect(answers(server)).toEqual([])
  // It asks again.
  await until(() => spoken(server).at(-1) === 'Say yes to approve, or no to cancel.')
  await quiet(() => !sounding)
  await sound(300, .0005)
  await words(300)
  await quiet(() => answers(server).length)
  expect(answers(server)).toEqual(['deny'])
})

it('picks the option that was said', async () => {
  const server = await asked({ kind: 'question', label: 'Which day suits you?', choices: ['Friday (Recommended)', 'Saturday'] }, ['Let’s do Friday.'])
  await until(() => spoken(server).length === 2)
  expect(spoken(server)).toEqual(['Which day suits you?', 'Your options are: Friday, Saturday.'])
  playing = 5
  await act(async () => sounding!())
  await until(() => !sounding)
  await sound(300, .0005)
  await words(300)
  await quiet(() => answers(server).length)
  expect(answers(server)).toEqual(['Friday (Recommended)'])
})

it('never listens for a password', async () => {
  const server = await asked({ kind: 'secret', label: 'Greenhouse API key' }, ['hunter two'])
  await until(() => spoken(server).length)
  expect(spoken(server)[0]).toContain('I need Greenhouse API key.')
  playing = 5
  await act(async () => sounding!())
  await until(() => pill().includes('type it in the box'))
  const before = server.calls.filter(c => c.path === '/api/voice/hear').length
  await words(1000)
  await sound(2000, .0005)
  expect(server.calls.filter(c => c.path === '/api/voice/hear').length).toBe(before)
  expect(answers(server)).toEqual([])
})

it('says nothing while the agent’s voice is off, and asks in writing', async () => {
  const server = await show({ voice: { hears: ['Go on.', 'Yes.'] }, reply: () => ({ text: 'All done.', ask: erase }) })
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await click('Mute Atlas\'s voice')
  await sound(300, .0005)
  await words(300)
  await quiet(() => pill().includes('say yes or no'))
  await sound(300, .0005)
  await words(300)
  await quiet(() => answers(server).length)
  expect(answers(server)).toEqual(['once'])
  await until(() => text().includes('All done.'))
  expect(spoken(server)).toEqual([])
})

it('goes on from the chat to the whole screen and back', async () => {
  const server = await show({ voice: { hears: ['What is next?'] }, reply: () => ({ text: 'Lunch.' }) })
  await act(async () => navigate(chatPath('default', id)))
  await until(() => has('Speak with your agent'))
  await click('Speak with your agent')
  await until(() => pill().includes('Listening'))
  await click('Open Azaris mode')
  await until(() => page.querySelector('[data-testid=cockpit]'))
  expect(getRoute()).toMatchObject({ page: 'speak', agent: 'default', session: id })
  expect(call()).toBeNull()
  expect(tracks.some(t => t.stopped)).toBe(false)
  await sound(300, .0005)
  await words(400)
  await sound(1000, .0005)
  await until(() => spoken(server).includes('Lunch.'))
  expect(sent(server)[0].message).toBe('What is next?')
  await click('EXIT')
  await until(() => pill().includes('Listening'))
  expect(getRoute()).toMatchObject({ page: 'chat', session: id })
  // Another page ends it.
  await act(async () => navigate('/app/documents'))
  await until(() => tracks.every(t => t.stopped))
  await act(async () => navigate('/app'))
})

it('starts and stops on the whole screen', async () => {
  await act(async () => navigate(chatPath('default', id, 'speak')))
  await show({}, 'Start voice')
  await until(() => !(find('Start voice') as HTMLButtonElement).disabled)
  expect(has('Dictate a message') || has('Speak with your agent')).toBe(false)
  await click('Start voice')
  await until(() => text().includes('LISTENING'))
  await click('Stop voice')
  expect(text()).toContain('STANDBY')
  expect(tracks.every(t => t.stopped)).toBe(true)
  await act(async () => navigate('/app'))
})
